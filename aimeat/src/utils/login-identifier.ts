/**
 * @file src/utils/login-identifier.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Reads what a person typed into a sign-in field. Three shapes arrive there and they
 *   must not be confused: an email address, a full GHII (`alice@node-id`, local or federated), and a
 *   plain owner handle. The `@` alone cannot tell them apart, which is why this is one function
 *   rather than an inline test at each call site: an email routed as a GHII becomes a federated
 *   login to a node named "gmail.com".
 *
 *   Also what a typed `name@somewhere` means when an account is MADE or invited: registration, the web
 *   verification, the email step, a first sign-in with an outside provider and an invitation read it here.
 * @structure parseLoginIdentifier(raw, nodeId) → { kind, localName, federatedNodeId } ·
 *   readAccountName(raw, nodeId) · readInvitedName(raw, nodeId) · remoteNameRefusal(name, remoteNode).
 * @usage const id = parseLoginIdentifier(req.body.username, config.nodeId);
 * @version-history
 *   v1.2.0 — 2026-12-26 — readAccountName, readInvitedName and remoteNameRefusal: the seven places that read
 *     a typed account name ask one rule (security review portion 76, coherence C9).
 *   v1.0.0 — 2026-08-07 — Extracted when POST /v1/ghii/login learned to accept a verified email.
 *   v1.1.0 — 2026-08-23 — Email shape via the shared, length-capped isValidEmail (CodeQL ReDoS).
 */
import { isValidEmail } from './email-validator.js';

export type LoginIdentifier =
    /** An email address — it SELECTS an account by its verified address; resolve it before lookup. */
    | { kind: 'email'; localName: string; federatedNodeId?: undefined }
    /** A GHII whose node part is another node — authentication belongs to that node. */
    | { kind: 'federated'; localName: string; federatedNodeId: string }
    /** A local handle, whether typed bare or as `alice@this-node-id`. */
    | { kind: 'local'; localName: string; federatedNodeId?: undefined };

/**
 * The name an account of THIS node gets, or is known by, from what a person typed: trimmed, in lower
 * case, with this node's own `@node-id` taken off. `remoteNode` says that the text names another place:
 * another node, or a mail host. No account is made or invited here under such a name; the caller refuses
 * it in its own words.
 */
export function readAccountName(raw: string, nodeId: string): { name: string; remoteNode?: string } {
    const value = raw.trim().toLowerCase();
    const at = value.indexOf('@');
    if (at === -1) return { name: value };
    const nodePart = value.substring(at + 1);
    const name = value.substring(0, at);
    return nodePart && nodePart !== nodeId ? { name, remoteNode: nodePart } : { name };
}

/**
 * The same for the form that opens an account from an invitation or a key. An email address typed there
 * gives its first part, as it always has: the person was invited by email and types the address they know.
 */
export function readInvitedName(raw: string, nodeId: string): { name: string; remoteNode?: string } {
    const read = readAccountName(raw, nodeId);
    return isValidEmail(raw) ? { name: read.name } : read;
}

/** The refusal of a new account under a name of another node: the code and the sentence. */
export function remoteNameRefusal(name: string, remoteNode: string): { code: 'FEDERATION_REGISTER_UNSUPPORTED'; message: string } {
    return {
        code: 'FEDERATION_REGISTER_UNSUPPORTED',
        message: `Cannot register here with a remote identity. "${name}" belongs to node ${remoteNode}. Try signing in instead.`,
    };
}

/** Classify a typed sign-in identifier. Trims and lowercases; never touches storage. */
export function parseLoginIdentifier(raw: string, nodeId: string): LoginIdentifier {
    const value = (raw || '').trim().toLowerCase();
    if (isValidEmail(value)) return { kind: 'email', localName: value };
    const at = value.indexOf('@');
    if (at === -1) return { kind: 'local', localName: value };
    const nodePart = value.substring(at + 1);
    const name = value.substring(0, at);
    if (nodePart && nodePart !== nodeId) return { kind: 'federated', localName: name, federatedNodeId: nodePart };
    return { kind: 'local', localName: name };
}
