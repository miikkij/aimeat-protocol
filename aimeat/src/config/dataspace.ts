/**
 * @file src/config/dataspace.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The settings of the Eclipse Dataspace Protocol provider (plan doc-mvwxcas3dom3, D8):
 *   whether this node answers DSP 2025-1 at all, how a participant of a data space proves who it is,
 *   which credential issuers each data space trusts, the static tokens of a test lab, the callback
 *   origins on a private network, and the TCK test mode. Every one is off or empty by default: a node
 *   that never set them answers 404 on /.well-known/dspace-version and on /dsp/.
 *
 *   The values are read raw here and parsed where they are used (services/dataspace/settings.ts), so a
 *   save on the Config page takes effect on the next request without a restart.
 * @structure DataspaceConfig · DATASPACE_AUTH_METHODS · DataspaceAuthMethod · DEFAULT_MAX_PROCESSES_PER_PARTICIPANT ·
 *   dataspaceDefaults · parseTrustedIssuers · trustedIssuersProblem · parseDataspaceAuth
 * @usage import { dataspaceDefaults } from './dataspace.js';   // spread by dataAccessDefaults()
 * @version-history
 *   v1.3.0 — 2026-12-24 — dataspaceCheckRevocation (AIMEAT_DATASPACE_CHECK_REVOCATION), off by default
 *     (Jouni, 2026-12-24).
 *   v1.2.0 — 2026-12-23 — parseTrustedIssuers (from services/dataspace/settings.ts) also answers the
 *     entries it cannot read, and trustedIssuersProblem says it (security review portion 49, F-2c8241e70d).
 *   v1.1.0 — 2026-11-02 — dataspaceMaxProcessesPerParticipant (AIMEAT_DATASPACE_MAX_PROCESSES_PER_PARTICIPANT,
 *     100, 0 no limit of its own): one participant's share of an owner's process room (secaudit2026nov02d
 *     round 13).
 *   v1.0.0 — 2026-11-01 — Initial (plan doc-mvwxcas3dom3, D8).
 */

/** How a DSP request proves its participant: a DCP self-issued ID token, or a configured static token. */
export const DATASPACE_AUTH_METHODS = ['dcp', 'static'] as const;
export type DataspaceAuthMethod = typeof DATASPACE_AUTH_METHODS[number];

/** The DSP provider settings, mixed into AimeatConfig. */
export interface DataspaceConfig {
    /** AIMEAT_DATASPACE_ENABLED: answer DSP 2025-1 (catalog, negotiation, transfer). Off by default. */
    dataspaceEnabled: boolean;
    /** AIMEAT_DATASPACE_AUTH: the verifiers a DSP request may pass, comma-separated. Default `dcp`. */
    dataspaceAuth: string;
    /**
     * AIMEAT_DATASPACE_TRUSTED_ISSUERS: the credential issuers each data space trusts.
     * `<dataspace>=<issuer DID>,<issuer DID>;<dataspace>=…`, or a bare DID list for one data space.
     * Empty: a participant that proves its DID is enough, and no credential is asked for. Not empty and
     * with no issuer that can be read: nobody is admitted (trustedIssuersProblem).
     */
    dataspaceTrustedIssuers: string;
    /**
     * AIMEAT_DATASPACE_CHECK_REVOCATION: ask the issuer's revocation list whether a membership credential is
     * revoked or suspended (services/dataspace/internal/status-list.ts). Off by default. It has an effect only with
     * trusted issuers set. While a list cannot be read, the last good copy is used for 24 hours; after
     * that, or with no copy, the participant is refused.
     */
    dataspaceCheckRevocation: boolean;
    /** AIMEAT_DATASPACE_STATIC_TOKENS (secret): `<participant id>=<token>;…`, for a test lab and the TCK. */
    dataspaceStaticTokens: string;
    /** AIMEAT_DATASPACE_CALLBACK_ORIGINS: private origins a callback may reach (a lab on 10.x or loopback). */
    dataspaceCallbackOrigins: string;
    /** AIMEAT_DATASPACE_PARTICIPANT_ID: the node's participant id. Empty: did:web of the public address. */
    dataspaceParticipantId: string;
    /** AIMEAT_DATASPACE_TCK_MODE: seed the TCK's ids and script its scenarios. Refused on a public node. */
    dataspaceTckMode: boolean;
    /**
     * AIMEAT_DATASPACE_MAX_PROCESSES_PER_PARTICIPANT: the most live negotiations and transfers one
     * participant holds with one owner, so one participant cannot take every process slot an owner has
     * (services/dataspace/internal/store.ts processRoom). 0: no limit of its own. Default 100.
     */
    dataspaceMaxProcessesPerParticipant: number;
}

/** The default of AIMEAT_DATASPACE_MAX_PROCESSES_PER_PARTICIPANT: a quarter of an owner's process room. */
export const DEFAULT_MAX_PROCESSES_PER_PARTICIPANT = 100;

/** A count from the environment: a whole number from 0 up, else the default. */
function countOr(v: string | undefined, dflt: number): number {
    const n = Number((v ?? '').trim());
    return (v ?? '').trim() !== '' && Number.isInteger(n) && n >= 0 && n <= 100_000 ? n : dflt;
}

/** The DSP provider settings, from the environment. */
export function dataspaceDefaults(): DataspaceConfig {
    return {
        dataspaceEnabled: process.env.AIMEAT_DATASPACE_ENABLED === 'true',
        dataspaceAuth: (process.env.AIMEAT_DATASPACE_AUTH ?? 'dcp').trim() || 'dcp',
        dataspaceTrustedIssuers: (process.env.AIMEAT_DATASPACE_TRUSTED_ISSUERS ?? '').trim(),
        dataspaceCheckRevocation: process.env.AIMEAT_DATASPACE_CHECK_REVOCATION === 'true',
        dataspaceStaticTokens: (process.env.AIMEAT_DATASPACE_STATIC_TOKENS ?? '').trim(),
        dataspaceCallbackOrigins: (process.env.AIMEAT_DATASPACE_CALLBACK_ORIGINS ?? '').trim(),
        dataspaceParticipantId: (process.env.AIMEAT_DATASPACE_PARTICIPANT_ID ?? '').trim(),
        dataspaceTckMode: process.env.AIMEAT_DATASPACE_TCK_MODE === 'true',
        dataspaceMaxProcessesPerParticipant: countOr(process.env.AIMEAT_DATASPACE_MAX_PROCESSES_PER_PARTICIPANT, DEFAULT_MAX_PROCESSES_PER_PARTICIPANT),
    };
}

/**
 * The trusted issuers of each data space (`ds=did1,did2;ds2=did3`, or a bare list for one data space
 * named `default`), and the entries that name no issuer: anything that does not begin with `did:`, and
 * a data space with nothing after its `=`.
 */
export function parseTrustedIssuers(value: unknown): { trusted: Map<string, string[]>; unreadable: string[] } {
    const trusted = new Map<string, string[]>();
    const unreadable: string[] = [];
    const raw = typeof value === 'string' ? value.trim() : '';
    for (const part of raw.split(';').map(s => s.trim()).filter(Boolean)) {
        const eq = part.indexOf('=');
        // A data space name holds no colon; a DID always does, so `did:web:x` alone is a bare list.
        const named = eq > 0 && !part.slice(0, eq).includes(':');
        const name = named ? part.slice(0, eq).trim() : 'default';
        const entries = (named ? part.slice(eq + 1) : part).split(',').map(s => s.trim()).filter(Boolean);
        const list = entries.filter(s => s.startsWith('did:'));
        if (!entries.length) unreadable.push(part);
        unreadable.push(...entries.filter(s => !s.startsWith('did:')));
        if (list.length) trusted.set(name, [...(trusted.get(name) ?? []), ...list]);
    }
    return { trusted, unreadable };
}

/**
 * What is wrong with a trusted-issuer value, for the operator; null when every entry was read or the
 * value is empty. An empty value asks for no credential. A value with no readable issuer admits nobody
 * (services/dataspace/verifier.ts): the operator asked for a credential, so it is not taken as empty.
 */
export function trustedIssuersProblem(value: unknown): string | null {
    const raw = typeof value === 'string' ? value.trim() : '';
    if (!raw) return null;
    const { trusted, unreadable } = parseTrustedIssuers(raw);
    if (trusted.size && !unreadable.length) return null;
    const named = unreadable.length ? `These entries are not issuers: ${unreadable.slice(0, 5).join(', ').slice(0, 300)}.` : 'It names no issuer.';
    return `${named} An issuer is its DID, which begins with did: in small letters, as in <data space>=did:web:issuer.example.`
        + (trusted.size ? ' The other issuers are in use.' : ' While the list holds no issuer that can be read, no participant with a signed token is admitted. To ask for no credential, leave the list empty.');
}

/** The verifiers a value names, in order; an unknown name is dropped, and none at all is `dcp`. */
export function parseDataspaceAuth(v: unknown): DataspaceAuthMethod[] {
    const names = typeof v === 'string' ? v.split(',').map(s => s.trim().toLowerCase()) : [];
    const out = names.filter((n): n is DataspaceAuthMethod => (DATASPACE_AUTH_METHODS as readonly string[]).includes(n));
    return out.length ? [...new Set(out)] : ['dcp'];
}
