/**
 * @file src/services/mandate/types.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The shapes of an agent mandate: a statement the node signs at its owner's request,
 *   saying what one agent may do, in whose name, within which limit and until when, for a
 *   counterparty outside this node to read and check.
 *
 *   THREE RECORDS. The signed body (MandateBody) is the payload of a node attestation of kind
 *   `agent-mandate` (services/attestation/attestation.ts): append-only, signed with the node's Ed25519 and
 *   ML-DSA-65 keys, never changed. Everything that changes (a withdrawal, how many times it was
 *   shown, a draft waiting for the owner) is in the owner's mandate book (book.ts), one record per
 *   account. A presentation is a token of purpose `mandate` (presentation.ts).
 *
 *   A MANDATE IS A PROOF, NOT AN ACCESS RIGHT. No route and no tool of this node reads a mandate to
 *   decide what a caller may do: the agent's own permissions decide that, as before.
 * @structure MANDATE_KIND · MandateBody · MandateEntry · ReceivedEntry · MandateBook · MandateStanding ·
 *   MandateError · MandateDeps
 * @usage import { MandateError, type MandateBody } from './types.js';
 * @version-history
 *   v1.1.0 — 2026-12-15 — MandateWithdrawnBecause (a deactivated or closed account); an entry remembers
 *     the presentations it counted (countedChecks), so one presentation counts once an hour; the window
 *     of a received mandate's bell notice.
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12, feature 4).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';

/** The attestation kind of a mandate. */
export const MANDATE_KIND = 'agent-mandate';
/** The body's own type word, so a reader of the bare payload knows what it is. */
export const MANDATE_TYPE = 'aimeat-agent-mandate';

export type MandatePer = 'order' | 'day' | 'month' | 'total';
export const MANDATE_PERS: readonly MandatePer[] = ['order', 'day', 'month', 'total'];

/** The amount the counterparty reads. The node states it and enforces it nowhere. */
export interface MandateLimit { amount: number; currency: string; per: MandatePer }

/** In whose name the agent acts: the account holder, or a company of that account. The name is read from the node's own records. */
export interface MandateName {
    kind: 'person' | 'company';
    name: string;
    company_id?: string;
    /** The company's registration number as the account recorded it, when it has one. The node does not check it against a register. */
    business_id?: string;
}

/** The signed payload: what a verifier hashes and checks the node's signature over. */
export interface MandateBody {
    type: typeof MANDATE_TYPE;
    version: 1;
    /** The node that signed, which is the node the agent's identity names. */
    node: string;
    /** The agent the mandate is for: its full identity. A mandate is for this agent and no other. */
    agent: string;
    /** The agent's registered Ed25519 key at signing, base64: a verifier may ask the agent to sign with it. */
    agent_key: string;
    /** The account holder who asked the node to sign, in person. */
    issuer: string;
    in_name_of: MandateName;
    /** What the agent may do, in the owner's words. */
    what: string;
    /** The agent's permission words the mandate names; each one was the agent's own at signing. */
    permissions: string[];
    limit: MandateLimit | null;
    valid_from: string;
    valid_until: string;
    /**
     * Where the standing is read, with `{id}` for the attestation's id: a withdrawal and the agent's
     * current permissions are not in this body, so a reader of the bare record is told where they are.
     */
    check: string;
}

/** One mandate in the owner's book: a draft an agent prepared, a signed one, or a withdrawn one. */
export interface MandateEntry {
    /** `draft-<uuid>` while prepared; the attestation id once signed. */
    id: string;
    state: 'prepared' | 'signed' | 'withdrawn';
    agent: string;
    what: string;
    permissions: string[];
    inNameOf: MandateName;
    limit: MandateLimit | null;
    validFrom?: string;
    validUntil: string;
    createdAt: string;
    /** Who prepared the draft, when an agent did. */
    preparedBy?: string;
    signedAt?: string;
    withdrawnAt?: string;
    withdrawnBy?: string;
    /** Times the agent attached it to an outgoing call. */
    shown: number;
    lastShownAt?: string;
    lastShownTo?: string;
    /** Times a counterparty checked one of those presentations at the check address. */
    checked: number;
    lastCheckedAt?: string;
    /**
     * The presentations counted lately: presentation id → when it was counted. A presentation counts
     * once in CHECK_COUNT_WINDOW_MS however often its address is read (check.ts).
     */
    countedChecks?: Record<string, string>;
}

export type MandateStanding = 'prepared' | 'in_force' | 'withdrawn' | 'expired' | 'narrowed' | 'agent_removed';

/**
 * Why a mandate the owner did not withdraw answers `withdrawn`: the operator deactivated the issuing
 * account (it comes back in force when the account is reactivated), or the account that asked for it
 * is gone, or its name now belongs to an account made after the signature.
 */
export type MandateWithdrawnBecause = 'account_disabled' | 'account_closed';

/** A mandate another party's agent showed to a principal of this account. */
export interface ReceivedEntry {
    id: string;
    at: string;
    /** The identity that presented it, as this node authenticated it or as the checker stated it. */
    from: string;
    /** The principal of this account it was shown to. */
    to: string;
    mandateId: string;
    /** Where it is checked. */
    url: string;
    /** The node that signed it. */
    node: string;
    agent: string;
    inNameOf: MandateName;
    what: string;
    limit: MandateLimit | null;
    validUntil: string;
    /** The standing the signing node answered when this node checked. */
    state: MandateStanding;
    /** The signature verified against the signing node's published keys. */
    genuine: boolean;
    /** The presenter is the agent the mandate names. */
    presenterMatches: boolean;
    via: 'message' | 'present' | 'check';
}

export interface MandateBook {
    v: 1;
    mandates: MandateEntry[];
    received: ReceivedEntry[];
}

/** A refusal with the REST status and code every surface answers. */
export class MandateError extends Error {
    constructor(readonly status: number, readonly code: string, message: string, readonly extra?: Record<string, unknown>) {
        super(message);
        this.name = 'MandateError';
    }
}

export interface MandateDeps { storage: Storage; config: AimeatConfig }

/** Where a mandate is checked: one address for a person's browser and for a program. */
export function checkUrlOf(deps: Pick<MandateDeps, 'config'>, id: string): string {
    return `${deps.config.baseUrl.replace(/\/+$/, '')}/v1/mandates/${encodeURIComponent(id)}`;
}

/** The most drafts and the most mandates one account's book holds. */
export const MAX_DRAFTS = 20;
export const MAX_MANDATES = 300;
export const MAX_RECEIVED = 200;
/** An ended mandate, and a mandate shown to this account, leave the book this many days later. */
export const ENDED_KEPT_DAYS = 365;
/** One presentation adds to a mandate's check count at most once in this time. */
export const CHECK_COUNT_WINDOW_MS = 60 * 60_000;
/** The most presentations a book entry remembers as counted. */
export const MAX_COUNTED_CHECKS = 50;
/** A mandate shown again to the same audience rings its bell again only after this time. */
export const RECEIVED_NOTICE_GAP_MS = 24 * 60 * 60_000;
