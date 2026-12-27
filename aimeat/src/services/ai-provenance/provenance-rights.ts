/**
 * @file src/services/ai-provenance/provenance-rights.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who may state how content was made: the one answer for a declaration
 *   (`ai_provenance`) and for attaching a record that exists (`ai_provenance_id`).
 *
 *   A DECLARATION. The owner in person always may. An app, an agent and an ecosystem app may with
 *   `provenance:write`. An app grant carries the owner's own GHII as its principal, so the identity
 *   alone reads as the person; the request's app grant (utils/request-context.ts currentAppGrant)
 *   is what tells them apart, for every write path at once.
 *
 *   AN ATTACH says "this record is about this content", which is a statement too: a record that names
 *   a human review, attached to other text, takes the visible AI label off it. Without the word a
 *   caller may attach
 *     - a record whose hash is the content's own hash, which is true whoever says it, and
 *     - the node's record of an AI call it watched, made by this caller or in the account's name, with
 *       nobody recorded as having read it. That is the flow every app and agent uses: ask the model,
 *       edit the answer, store it with the id the call returned. Such a record claims no review, so
 *       it can only add a label.
 *   Any other record is treated as an id the caller does not have: the write goes on and carries what
 *   it would have carried without the id, and the answer says the record was not attached
 *   (services/ai/provenance-echo.ts).
 * @structure PROVENANCE_WRITE_SCOPE · ProvenanceScopeError · mayDeclareProvenance() · namesOtherContent() ·
 *   attachableProvenance()
 * @usage
 *   const may = await mayDeclareProvenance(storage, principal, sessionScopes);
 *   const id = await attachableProvenance(storage, { principal, id: input.ai_provenance_id, contentHash });
 * @version-history
 *   v1.0.1 — 2026-12-23 — ProvenanceScopeError carries its status and answer code, so a route that does
 *     not catch it answers 403 SCOPE_DENIED and not 500 (security review portion 38, round 1).
 *   v1.0.0 — 2026-12-23 — Initial: the declaration rule moved here from provenance.ts, with the app grant
 *     and the attach rule (security review portion 38, F-716234f5ea, F-fd7518e417).
 */
import type { Storage, AiProvenanceRecordRow } from '../../storage/interface.js';
import { levelInvolvesModel, type AiHumanInvolvement, type AiProvenanceLevel } from '../../models/ai-provenance-schemas.js';
import { isGEAI, localAccountName, ownerGhiiOf, parseGAII } from '../../utils/gaii.js';
import { currentAppGrant, type RequestAppGrant } from '../../utils/request-context.js';
import { scopeIsCovered } from '../../utils/scope-coverage.js';
import { serviceAsk } from '../permission-ask.js';
import { noteScopeUse } from '../scope/use.js';

/** The scope that permits ASSERTING how content was made. Gates POST /v1/provenance and every
 *  declaration a write carries, over REST and MCP: one name, so the surfaces cannot answer differently. */
export const PROVENANCE_WRITE_SCOPE = 'provenance:write';

/**
 * Thrown when a caller declares provenance without holding `provenance:write`. For an agent the
 * message carries the address where its person allows the word with one press and the sentence to
 * hand them (services/permission-ask.ts serviceAsk), since every route that catches this answers with
 * the message; `allowUrl` is that address, absent for any other caller. For an app it says what its
 * author adds, because the word reaches an app's grant through its `aimeat-scopes`.
 */
export class ProvenanceScopeError extends Error {
  readonly code = 'SCOPE_DENIED';
  /** What the node's error handler answers when the route does not catch it (middleware/fallback-handlers.ts). */
  readonly status = 403;
  readonly answerCode = 'SCOPE_DENIED';
  readonly allowUrl?: string;
  constructor(readonly heldScopes: string[], principal?: string, baseUrl?: string, opts: { app?: boolean } = {}) {
    const ask = principal && !opts.app ? serviceAsk(principal, [PROVENANCE_WRITE_SCOPE], baseUrl) : null;
    const how = opts.app
      ? `The app's author adds ${PROVENANCE_WRITE_SCOPE} to the app's <meta name="aimeat-scopes"> (keeping the scopes it already asks for) and `
        + 'publishes it again; the person approves the permission at their next sign-in. Until then, omit'
      : ask ? `${ask.text} Until then, omit` : 'Omit';
    super(
      `Scope "${PROVENANCE_WRITE_SCOPE}" required to declare ai_provenance. Held: `
      + `[${heldScopes.join(', ')}]. ${how} the block${opts.app ? ': the content is then stored with no statement about how it was made.' : ' to let the node record what it observed instead.'}`);
    this.name = 'ProvenanceScopeError';
    if (ask) this.allowUrl = ask.allow_url;
  }
}

/** The app grant this request carries, when `principal` is the account it acts in; else undefined. */
function appActingAs(principal: string): RequestAppGrant | undefined {
  const grant = currentAppGrant();
  return grant && localAccountName(principal) === localAccountName(grant.owner) ? grant : undefined;
}

/** What a declaration says, as far as the right to make it goes. */
export interface StatementMade {
  level: AiProvenanceLevel;
  humanInvolvement?: AiHumanInvolvement;
  /** The content itself carries this statement (DeclaredProvenance.statedInContent). */
  statedInContent?: boolean;
}

/**
 * May this principal state how content was made?
 *
 * Mirrors requireScope(): a global `*` passes, a domain wildcard passes, and the owner in person
 * bypasses scopes while an app, an agent and an ecosystem app never do. The lookup happens only when
 * a statement is present, so a caller that says nothing costs no query.
 *
 * Why it is asked at all: the node's own observation is not a privilege, but ASSERTING how content was
 * made is. `POST /v1/provenance` asks this scope, and a declaration in a write is the same act.
 */
export async function mayDeclareProvenance(
  storage: Storage, principal: string, sessionScopes?: readonly string[], statement?: StatementMade,
): Promise<{ ok: true } | { ok: false; scopes: string[]; app?: boolean }> {
  if (!isGEAI(principal) && parseGAII(principal) === null) {
    const app = appActingAs(principal);
    // The person writing through their own session acts for themselves.
    if (!app) return { ok: true };
    const held = sessionScopes ? sessionScopes.filter(s => scopeIsCovered([...app.scopes], s)) : [...app.scopes];
    if (scopeIsCovered(held, PROVENANCE_WRITE_SCOPE)) return { ok: true };
    // The content says a model made it and claims no review. The node repeats that and takes nobody's
    // word for more, which is what an agent without the word gets from the node's own stamp.
    if (statement?.statedInContent && levelInvolvesModel(statement.level) && (statement.humanInvolvement ?? 'none') === 'none') return { ok: true };
    return { ok: false, scopes: held, app: true };
  }
  const scopes = isGEAI(principal)
    ? (await storage.getEcosystemApp(principal))?.scopes ?? []
    : (await storage.getAgent(principal))?.defaultScopes ?? [];
  // The word is asked of the grant as it stands AND, when the caller has it, of the session's own
  // words: a session narrower than its grant does not gain the word from the record (secaudit
  // 2026-10, C3). scopeIsCovered is the rule requireScope applies.
  const held = sessionScopes ? [...sessionScopes] : scopes;
  if (scopeIsCovered(scopes, PROVENANCE_WRITE_SCOPE) && scopeIsCovered(held, PROVENANCE_WRITE_SCOPE)) {
    // requireScope never sees this word, so the usage record of a `*` agent is told here.
    if (!isGEAI(principal)) noteScopeUse(principal, [PROVENANCE_WRITE_SCOPE]);
    return { ok: true };
  }
  return { ok: false, scopes: held };
}

/** The node's record of an AI call it watched, in this caller's or its account's name, that claims no review. */
function isOwnWatchedCall(row: AiProvenanceRecordRow, principal: string): boolean {
  const at = row.record.attestation;
  return at?.stampedBy === 'node' && at.observed === true
    && row.record.humanInvolvement === 'none' && levelInvolvesModel(row.record.level)
    && (row.principal === principal || row.principal === ownerGhiiOf(principal));
}

/**
 * Does a record that names a content hash name other content than this? A record without a hash names
 * none, and an item whose hashes are given matches on any of them. The one comparison, for a stored
 * file (services/stored-files/internal/provenance.ts) and a memory record (provenance-attach.ts).
 */
export function namesOtherContent(recordHash: string | null | undefined, hashes: readonly string[]): boolean {
  return !!recordHash && !hashes.includes(recordHash);
}

/** What an attach is asked with. */
export interface AttachRequest {
  /** The resolved identity of the writer. */
  principal: string;
  /** The record id the caller named. */
  id: string | undefined;
  /** The session's own words, when the caller has them. */
  scopes?: readonly string[];
  /** The hashes of the content the record would be attached to, when the bytes are at hand. */
  contentHashes?: readonly string[];
  /** The id comes from the node's own code (a record it keeps, a call it just made), never from a request. */
  fromNode?: boolean;
}

/**
 * Resolve a caller-supplied provenance id to a record this caller may attach to its item, or why not:
 * `foreign` for no such record and for another account's (one answer, so it tells nobody which ids
 * exist), `scope` for a record of the account that this caller may not put on other content.
 *
 * A write path that took the id on trust would be a way to point a public item at SOMEONE ELSE'S
 * private record and publish it: visibility follows the content, so attaching is exactly the act that
 * makes a record resolvable.
 */
export async function attachableProvenance(
  storage: Storage, req: AttachRequest,
): Promise<{ ok: true; row: AiProvenanceRecordRow } | { ok: false; why: 'foreign' } | { ok: false; why: 'scope'; scopes: string[]; app?: boolean }> {
  if (!req.id) return { ok: false, why: 'foreign' };
  const row = await storage.getAiProvenance(req.id);
  if (!row || row.ownerGhii !== ownerGhiiOf(req.principal)) return { ok: false, why: 'foreign' };
  if (req.fromNode || (row.contentHash && req.contentHashes?.includes(row.contentHash))) return { ok: true, row };
  if (isOwnWatchedCall(row, req.principal)) return { ok: true, row };
  const may = await mayDeclareProvenance(storage, req.principal, req.scopes);
  return may.ok ? { ok: true, row } : { ok: false, why: 'scope', scopes: may.scopes, ...(may.app ? { app: true } : {}) };
}
