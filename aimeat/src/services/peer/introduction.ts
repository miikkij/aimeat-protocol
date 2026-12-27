/**
 * @file src/services/peer/introduction.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The checks and the bounds of POST /v1/federation/peer/introduce, which takes no sign-in.
 *
 *   THE BODY. Every field is checked for its kind and its length before anything is read, used or stored.
 *   A node id is what the setup accepts (services/node/setup-env.ts), so no id with an `@` or a `#` becomes a
 *   peer that a person's identity could be confused with. A note over its length is cut, as before; every
 *   other wrong field is 400 INVALID_INPUT, the code an introduction with a missing field has had.
 *
 *   THE BOUNDS. An introduction leaves a row, and an open join leaves a peer that is in the public
 *   directory and is asked for its health at an address its sender chose. One address leaves at most
 *   `federation.introductions_per_hour` of either in an hour, and an open join takes OPEN_JOINS_PER_DAY new
 *   nodes a day, the number an open network role has.
 * @structure INTRODUCTION_NOTE_MAX · introductionProblem(body) · boundedNote(message) · introductionWindow() ·
 *   countOpenJoin(storage)
 * @usage
 *   const problem = introductionProblem(req.body);
 *   const wait = introductionWindow();              // one per router
 *   const seconds = wait(req.ip ?? '', config.federationIntroductionsPerHour);
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial; boundedNote and the window per address moved from
 *     routes/federation-peer/introduce.ts (security review portion 47).
 */
import { z } from 'zod';
import { INPUT_LIMITS, documentText } from '../../models/input-limits.js';
import type { Storage } from '../../storage/interface.js';
import { countWithinDay } from '../federation/network/open-join-count.js';
import { OPEN_JOINS_PER_DAY } from '../federation/network/admission.js';
import { NODE_ID_RE } from '../node/setup-env.js';
import { NS_PEER_ORIGIN } from './origin.js';

/** The longest introduction note stored, the bound the outbound peering request has (PeeringRequestSchema). */
export const INTRODUCTION_NOTE_MAX = 10_000;
/** The window the per-address bound on introductions counts in. */
const INTRODUCTION_WINDOW_MS = 3_600_000;
/** Addresses remembered at once by that bound; the oldest goes first past it. */
const INTRODUCTION_ADDRESSES_MAX = 10_000;

const IntroductionSchema = z.object({
    node_id: z.string().max(100).regex(NODE_ID_RE, 'letters, digits, dots, dashes and underscores, starting with a letter or a digit, up to 100 characters'),
    node_url: z.string().max(500),
    // Its form and its strength are checked by ed25519PublicKeyProblem, with a code of its own.
    public_key: z.string().max(INPUT_LIMITS.text),
    signature: z.string().max(512).nullish(),
    timestamp: z.string().max(64).nullish(),
    // boundedNote cuts a long note, so its length refuses nobody here; the request body limit holds it.
    message: documentText().nullish(),
    invite_token: z.string().max(512).nullish(),
    audience: z.string().max(200).nullish(),
    audience_signature: z.string().max(512).nullish(),
});

/** What is wrong with the body of an introduction, in one sentence; null when nothing is. */
export function introductionProblem(body: unknown): string | null {
    const checked = IntroductionSchema.safeParse(body);
    if (checked.success) return null;
    const first = checked.error.issues[0];
    return `${first.path.join('.') || 'The body'}: ${first.message}`;
}

/** An introduction's note as stored: cut to the bound. */
export function boundedNote(message: unknown): string {
    return typeof message === 'string' ? message.slice(0, INTRODUCTION_NOTE_MAX) : '';
}

/**
 * A counter of introductions per address: seconds until `address` may leave another one, or null when it
 * may now (and this one is counted). `limit` 0 is no limit (secaudit2026oct26, unbounded pending peering requests).
 */
export function introductionWindow(): (address: string, limit: number) => number | null {
    // process-local: each process counts what it answered itself, so two processes let through twice the limit at most.
    const byAddress = new Map<string, number[]>();
    return (address, limit) => {
        if (!limit || limit <= 0) return null;
        const now = Date.now();
        const recent = (byAddress.get(address) ?? []).filter(t => t > now - INTRODUCTION_WINDOW_MS);
        if (recent.length >= limit) {
            byAddress.set(address, recent);
            return Math.max(1, Math.ceil((recent[0] + INTRODUCTION_WINDOW_MS - now) / 1000));
        }
        recent.push(now);
        byAddress.delete(address);
        byAddress.set(address, recent);
        while (byAddress.size > INTRODUCTION_ADDRESSES_MAX) {
            const oldest = byAddress.keys().next().value;
            if (oldest === undefined) break;
            byAddress.delete(oldest);
        }
        return null;
    };
}

/** Count one new node an open join lets in today; false when the day is full, and then nothing is counted. */
export function countOpenJoin(storage: Storage): Promise<boolean> {
    return countWithinDay(storage, NS_PEER_ORIGIN, 'openjoin', OPEN_JOINS_PER_DAY);
}
