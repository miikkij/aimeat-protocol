/**
 * @file src/services/dataspace/internal/status-list.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Is a participant's credential revoked or suspended at its issuer (Jouni, 2026-12-24)?
 *   Asked by ./presentation.ts when the operator turned on AIMEAT_DATASPACE_CHECK_REVOCATION; off by
 *   default, and then nothing here runs.
 *
 *   THE RULES are those of the two DCP 1.0 profiles: Bitstring Status List v1.0 (vc20-bssl/jwt,
 *   https://www.w3.org/TR/vc-bitstring-status-list/ 2.1, 2.2, 3.2, 3.4) and StatusList2021 (vc11-sl2021/jwt,
 *   https://www.w3.org/TR/2023/WD-vc-status-list-20230427/ 3.2). The credential's `credentialStatus` names
 *   a list credential by its address and a place in it; the list is a credential of its own, signed as a
 *   JWT; one bit per credential, the first is the left-most, and 1 is revoked or suspended. A list shorter
 *   than 131072 entries is refused, as the specification requires. `ttl` is not read (DCP profile remark).
 *   Of the purposes, `revocation` and `suspension` refuse; `refresh` and `message` do not invalidate a
 *   credential and are not read. A credential that names no list passes: there is nothing to check.
 *
 *   WHO SIGNS THE LIST. The credential's own issuer, or another issuer the operator trusts for the same
 *   data space: the specification lets the two differ and leaves the trust to the verifier (3.2, note).
 *
 *   WHEN THE LIST CANNOT BE READ (no answer, a bad signature, a list past its validity): the last good copy
 *   is used for LAST_GOOD_MS after it was read, while it is inside its own validity, so an issuer's short
 *   outage does not stop its data space. With no such copy the credential is refused, and the reason says
 *   that the list could not be read, so the participant can try again. DCP 1.0, Verifiable Presentation
 *   Protocol, "Presentation Validation", steps 6 and 8: the status MUST be validated, and a presentation
 *   with a step that fails is invalid
 *   (https://eclipse-dataspace-dcp.github.io/decentralized-claims-protocol/v1.0/).
 *
 *   BOUNDS. safeFetch with ten seconds and LIST_MAX_BYTES; only https, except an origin the operator listed
 *   in AIMEAT_DATASPACE_CALLBACK_ORIGINS; the list is inflated to at most BITS_MAX_BYTES. A list is read at
 *   most every FRESH_MS and an issuer that did not answer is asked again after RETRY_MS, one request at a
 *   time per list; at most LISTS_MAX lists are kept, in this process.
 * @structure checkStatus · StatusVerdict · FetchText · defaultFetchText · clearStatusLists · FRESH_MS · LAST_GOOD_MS
 * @usage const s = await checkStatus(vc, { issuer, trusted, allowOrigins }); if (!s.ok) refuse(s.reason);
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (Jouni, 2026-12-24).
 */
import { safeFetch } from '../../../utils/url-validator.js';
import { inflateCapped, isGzip, readTextCapped } from '../../../utils/read-capped.js';
import { logger } from '../../../utils/logger.js';
import { insideValidity, readCredentialJwt, signedByIssuer, typesOf } from './credential-jwt.js';
import type { FetchJson } from '../did-resolve.js';

export type StatusVerdict = { ok: true } | { ok: false; reason: string };

/** The body of a list as text, null past the ceiling. Injected in unit tests. */
export type FetchText = (url: string) => Promise<{ status: number; text: string | null }>;

/** How long a list is used before it is read again: a revocation is seen within this time. */
export const FRESH_MS = 5 * 60_000;
/** How long the last good copy is used while the list cannot be read. */
export const LAST_GOOD_MS = 24 * 3600_000;
/** How soon a list that could not be read is asked for again. */
const RETRY_MS = 60_000;
const LIST_MAX_BYTES = 2 * 1024 * 1024;
/** The inflated list: eight million credentials of one bit. */
const BITS_MAX_BYTES = 1024 * 1024;
const MIN_ENTRIES = 131_072;
const LISTS_MAX = 50;
/** The most `credentialStatus` entries of one credential. */
const ENTRIES_MAX = 10;

/** The entry type of each profile, its list's credential type and subject type. */
const KINDS: Record<string, { credential: string; subject: string; multibase: boolean }> = {
    BitstringStatusListEntry: { credential: 'BitstringStatusListCredential', subject: 'BitstringStatusList', multibase: true },
    StatusList2021Entry: { credential: 'StatusList2021Credential', subject: 'StatusList2021', multibase: false },
};
const REFUSING = ['revocation', 'suspension'];

interface StatusList { bits: Buffer; purposes: string[]; vc: Record<string, unknown>; readAt: number }
interface Kept { list?: StatusList; triedAt: number; problem?: string }
type ListRead = { list: StatusList } | { problem: string };

export interface StatusDeps {
    /** The credential's own issuer. */
    issuer: string;
    /** Every issuer the operator trusts for the credential's data space. */
    trusted: readonly string[];
    allowOrigins: string[];
    fetchJson?: FetchJson;
    fetchText?: FetchText;
}

// process-local: a copy of a list its issuer publishes; another process or a restart reads it again
const kept = new Map<string, Kept>();
// process-local: the reads under way here, so two checks at once fetch a list once; another process fetches its own
const running = new Map<string, Promise<ListRead>>();

/** Forget every kept list (unit tests). */
export function clearStatusLists(): void { kept.clear(); running.clear(); }

export function defaultFetchText(allowOrigins: readonly string[]): FetchText {
    return async url => {
        const res = await safeFetch(url, {
            headers: { Accept: 'application/vc+jwt, application/jwt, */*;q=0.1' },
            ...(allowOrigins.length ? { allowOrigins } : {}),
            signal: AbortSignal.timeout(10_000),
        });
        return { status: res.status, text: await readTextCapped(res, LIST_MAX_BYTES) };
    };
}

/** The credential JWT in a list's answer: the JWT itself, or an enveloped credential around it. */
function jwtIn(body: string): string {
    const text = body.trim();
    if (!text.startsWith('{') && !text.startsWith('"')) return text;
    try {
        const v = JSON.parse(text) as unknown;
        if (typeof v === 'string') return v;
        const id = (v as { id?: unknown } | null)?.id;
        return (typeof id === 'string' && /^data:application\/(?:vc\+)?jwt,(.+)$/.exec(id)?.[1]) || '';
    } catch (err) {
        logger.debug('dataspace: a revocation list is neither a JWT nor JSON', { error: String(err) });
        return '';
    }
}

/** The bits of `encodedList` (3.4), or null when it is not one. */
function expand(encoded: unknown, multibase: boolean): Buffer | null {
    if (typeof encoded !== 'string' || (multibase && !encoded.startsWith('u'))) return null;
    // Buffer reads both base64 alphabets, with and without padding.
    const zipped = Buffer.from(multibase ? encoded.slice(1) : encoded, 'base64');
    if (!isGzip(zipped)) return null;
    try { return inflateCapped(zipped, BITS_MAX_BYTES); } catch (err) {
        logger.debug('dataspace: a revocation list does not inflate', { error: String(err) });
        return null;
    }
}

/** Read and verify the list at `url`. */
async function readList(url: string, kind: string, deps: StatusDeps): Promise<ListRead> {
    let res: { status: number; text: string | null };
    try { res = await (deps.fetchText ?? defaultFetchText(deps.allowOrigins))(url); } catch (err) {
        return { problem: `it did not answer (${(err as Error).message})` };
    }
    if (res.status !== 200) return { problem: `it answered ${res.status}` };
    if (res.text === null) return { problem: 'its answer is larger than this server reads' };
    const jwt = jwtIn(res.text);
    const c = jwt ? readCredentialJwt(jwt) : null;
    if (!c) return { problem: 'its answer is not a credential signed as a JWT' };
    const k = KINDS[kind]!;
    if (c.issuer !== deps.issuer && !deps.trusted.includes(c.issuer)) return { problem: 'it is signed by an issuer this server does not trust' };
    if (!typesOf(c.vc.type).includes(k.credential)) return { problem: `it is not a ${k.credential}` };
    if (!insideValidity(c.vc)) return { problem: 'its own validity has ended or not begun' };
    if (!await signedByIssuer(jwt, c, deps)) return { problem: 'its signature does not verify' };
    const subject = (Array.isArray(c.vc.credentialSubject) ? c.vc.credentialSubject[0] : c.vc.credentialSubject) as Record<string, unknown> | undefined;
    if (!subject || !typesOf(subject.type).includes(k.subject)) return { problem: `it holds no ${k.subject}` };
    const bits = expand(subject.encodedList, k.multibase);
    if (!bits) return { problem: 'its list cannot be read, or is larger than this server reads' };
    return { list: { bits, purposes: typesOf(subject.statusPurpose), vc: c.vc, readAt: Date.now() } };
}

/** The list at `url`: a fresh copy, else read now, else the last good copy, else what is wrong. */
async function listAt(url: string, kind: string, deps: StatusDeps): Promise<ListRead> {
    // The issuer is in the key: a list is trusted for the issuer that names it.
    const key = JSON.stringify([deps.issuer, kind, url]);
    const now = Date.now();
    const have = kept.get(key);
    const usable = have?.list && insideValidity(have.list.vc, now) ? have.list : undefined;
    if (usable && now - usable.readAt < FRESH_MS) return { list: usable };
    const lastGood = (): ListRead | null => (usable && now - usable.readAt < LAST_GOOD_MS ? { list: usable } : null);
    if (have?.problem && now - have.triedAt < RETRY_MS) return lastGood() ?? { problem: have.problem };
    let run = running.get(key);
    if (!run) {
        run = readList(url, kind, deps).finally(() => running.delete(key));
        running.set(key, run);
    }
    const got = await run;
    kept.delete(key);
    while (kept.size >= LISTS_MAX) kept.delete(kept.keys().next().value as string);
    if ('list' in got) { kept.set(key, { list: got.list, triedAt: now }); return got; }
    kept.set(key, { ...(have?.list ? { list: have.list } : {}), triedAt: now, problem: got.problem });
    const old = lastGood();
    logger.warn('dataspace: a revocation list could not be read', { issuer: deps.issuer, url, problem: got.problem, ...(old ? { using: 'the last good copy' } : { using: 'none: its participants are refused' }) });
    return old ?? got;
}

/** The value at `index`, `size` bits long, left-most bit first; null outside the list. */
function valueAt(bits: Buffer, index: number, size: number): number | null {
    const start = index * size;
    if (start + size > bits.length * 8) return null;
    let v = 0;
    for (let i = start; i < start + size; i++) v = v * 2 + ((bits[i >> 3]! >> (7 - (i & 7))) & 1);
    return v;
}

const no = (why: string): StatusVerdict => ({ ok: false, reason: `This server checks whether a membership credential is revoked, and ${why}` });

/** One entry of `credentialStatus`. */
async function checkEntry(entry: unknown, deps: StatusDeps): Promise<StatusVerdict> {
    const e = (entry && typeof entry === 'object' ? entry : {}) as Record<string, unknown>;
    const kind = typesOf(e.type).find(t => Object.hasOwn(KINDS, t));
    if (!kind) return no(`it cannot read the status method of yours (${typesOf(e.type).join(', ').slice(0, 100) || 'none named'}). It reads BitstringStatusListEntry and StatusList2021Entry.`);
    const purpose = e.statusPurpose;
    if (typeof purpose !== 'string') return no('yours names no statusPurpose.');
    if (!REFUSING.includes(purpose)) return { ok: true };
    const index = /^\d{1,12}$/.test(String(e.statusListIndex)) ? Number(e.statusListIndex) : -1;
    const size = e.statusSize === undefined ? 1 : e.statusSize;
    if (index < 0 || typeof size !== 'number' || !Number.isInteger(size) || size < 1 || size > 32) return no('yours names no place in the list.');
    const url = typeof e.statusListCredential === 'string' && URL.canParse(e.statusListCredential) ? new URL(e.statusListCredential) : null;
    if (!url || (url.protocol !== 'https:' && !deps.allowOrigins.includes(url.origin))) return no('yours names no https address of the list.');
    const got = await listAt(url.href, kind, deps);
    if ('problem' in got) return no(`the list of your issuer (${deps.issuer}) could not be read: ${got.problem}. Try again later, or ask your issuer.`);
    const { list } = got;
    if (!list.purposes.includes(purpose)) return no(`the list of your issuer is not a list of ${purpose}.`);
    if ((list.bits.length * 8) / size < MIN_ENTRIES) return no(`the list of your issuer has fewer than ${MIN_ENTRIES} entries, which its specification does not allow.`);
    const value = valueAt(list.bits, index, size);
    if (value === null) return no('yours names a place outside the list of your issuer.');
    if (value === 0) return { ok: true };
    return { ok: false, reason: purpose === 'suspension' ? 'Your membership credential is suspended at its issuer.' : 'Your membership credential is revoked at its issuer.' };
}

/** The status of one verified credential: the first entry that refuses it decides. */
export async function checkStatus(vc: Record<string, unknown>, deps: StatusDeps): Promise<StatusVerdict> {
    const s = vc.credentialStatus;
    const entries = Array.isArray(s) ? s : s === undefined || s === null ? [] : [s];
    if (entries.length > ENTRIES_MAX) return no(`yours names more than ${ENTRIES_MAX} status entries.`);
    for (const e of entries) {
        const v = await checkEntry(e, deps);
        if (!v.ok) return v;
    }
    return { ok: true };
}
