/**
 * @file src/services/stored-files/owner-target.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description "Store this file under my OWNER's name, not mine": the one place that decides where a
 *   file upload lands when the caller asks for owner_scope. POST /v1/storage (inline, presigned and raw
 *   body) and aimeat_storage_upload both ask it, so the two surfaces cannot drift apart; the CLI handler
 *   forwards the flag to the route.
 *
 *   WHY. An agent's upload always landed in the agent's own namespace, so a file the person keeps (a CV
 *   they replace now and then) could not be replaced from a chat at all, and an owner-only app had to be
 *   built so the person could press a button for it (pitfall data/owner-files-via-owner-signed-app).
 *
 *   THE RULE, in the order it is asked:
 *     - no owner_scope: the caller's own namespace, as before;
 *     - a caller whose namespace is already the owner's (the person in person, an app grant): the flag
 *       adds nothing;
 *     - an ecosystem app, a visitor from another node, the shared anonymous principal: refused, because
 *       none of them writes into a person's own namespace;
 *     - an agent without storage:write-as-owner: SCOPE_DENIED, with the sentence and the address where
 *       its person gives the word (services/permission-ask.ts);
 *     - an agent with it: the owner's GHII. The owner is always the caller's own owner; nothing in the
 *       request names one, so an agent of another owner cannot reach this owner's files.
 *   The word is outside every wildcard (utils/scope-coverage.ts STORAGE_WRITE_AS_OWNER_SCOPE).
 * @structure FileTargetCaller · FileTargetDenied · resolveFileWriteTarget(caller, ownerScope, baseUrl?)
 * @usage
 *   const target = resolveFileWriteTarget(callerOf(req, config.nodeId, storage), ownerScope, config.baseUrl);
 *   if ('deny' in target) return res.status(target.deny.status).json(error(nodeId, target.deny.code, target.deny.message, undefined, target.deny.details));
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (pitfall data/owner-files-via-owner-signed-app).
 */
import { STORAGE_WRITE_AS_OWNER_SCOPE, scopeIsCovered } from '../../utils/scope-coverage.js';
import type { CallerKind } from '../caller-facts.js';
import { serviceAsk } from '../permission-ask.js';

/** What the decision reads of a caller; a CallerContext has every field. */
export interface FileTargetCaller {
    /** The namespace the caller writes under by default (resolveIdentity). */
    readonly principal: string;
    /** The caller's own owner as a GHII on this node. */
    readonly ownerGhii: string;
    readonly kind: CallerKind;
    readonly scopes: readonly string[];
    readonly visitor?: boolean;
    readonly anonymous?: boolean;
}

/** A refusal both surfaces render: REST as status + error envelope, MCP as `CODE: message`. */
export interface FileTargetDenied {
    deny: { status: number; code: string; message: string; details?: { allow_url: string } };
}

/** Where the file lands: `gaii`, and whether it is the owner's namespace reached on the word. */
export type FileWriteTarget = { gaii: string; asOwner: boolean } | FileTargetDenied;

/** Decide where a file upload lands for `caller`; see the rule in the file header. */
export function resolveFileWriteTarget(caller: FileTargetCaller, ownerScope: boolean, baseUrl?: string): FileWriteTarget {
    if (!ownerScope || caller.principal === caller.ownerGhii) return { gaii: caller.principal, asOwner: false };
    if (caller.kind !== 'agent' || caller.visitor || caller.anonymous) {
        return { deny: {
            status: 403, code: 'FORBIDDEN',
            message: 'owner_scope stores a file under the owner\'s name, which only an agent of that owner may ask for. Leave owner_scope out to store the file under your own name.',
        } };
    }
    if (!scopeIsCovered(caller.scopes, STORAGE_WRITE_AS_OWNER_SCOPE)) {
        const ask = serviceAsk(caller.principal, [STORAGE_WRITE_AS_OWNER_SCOPE], baseUrl);
        return { deny: {
            status: 403, code: 'SCOPE_DENIED',
            message: `Scope "${STORAGE_WRITE_AS_OWNER_SCOPE}" is required to store a file under the owner's name; "Full access" does not include it. `
                + (ask ? ask.text : 'Your owner gives it per agent in Settings & Controls > Agents > the agent > permissions > Storage.'),
            ...(ask?.allow_url ? { details: { allow_url: ask.allow_url } } : {}),
        } };
    }
    return { gaii: caller.ownerGhii, asOwner: true };
}
