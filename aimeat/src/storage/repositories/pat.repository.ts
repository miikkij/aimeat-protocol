/**
 * @file pat.repository.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Storage contract for owner-created Personal Access Tokens (PATs):
 *   reusable, revocable Bearer tokens an owner issues for agents to authenticate
 *   and act (e.g. drive/verify a webapp they built). A token grants either selected
 *   agent scopes (scoped test GAII) or — when explicitly chosen — full owner / operator
 *   access. Only the SHA-256 hash of the raw token is ever stored.
 * @structure PatRecord shape; PatRepository interface (create/get-by-hash/list/revoke/touch).
 * @usage Implemented by each storage provider (SQLite, MongoDB) and composed into the Storage interface.
 * @version-history
 * 2026-12-25 - setPatScopesIf: the scope list written on the list that was read, for the once-only step
 *   that keeps the callers of extensions working (services/scope-keep/caller-scope-keep.ts).
 * 2026-12-13 - parentId: the token whose session made this one, so a revoke reaches the tokens it
 *   made; listPats takes includeRevoked (security review M3).
 * 2026-10-25 - getPatById: a JWT exchanged from a PAT names the PAT's id, and the credential check
 *   reads the row by it on every request (secaudit2026oct22, exchanged-pat-jwt-outlives-revoke).
 * v1.0.0 - 2026-06-03 - Initial (plan 2026-06-03-agent-access-tokens).
 */

export interface PatRecord {
  id: string;              // public id for list / revoke
  tokenHash: string;       // SHA-256 of the raw token (lookup key) — raw token is never stored
  label: string;           // user-facing name
  owner: string;           // owning GHII owner name
  scopes: string[];        // selected agent scopes (enforced on exchange unless grantOwner)
  grantOwner: boolean;     // "Full": the token acts as the owner GHII
  grantOperator: boolean;  // adds the operator role (only settable by an operator owner)
  readOwnerData: boolean;  // agent-scope tokens only: read the owner's data instead of a sandbox
  gaii: string;            // dedicated test GAII used when not grantOwner; ignored for owner/operator
  createdAt: string;       // ISO
  expiresAt: string | null;// ISO; null = no expiry
  lastUsedAt: string | null;
  revoked: boolean;
  /** The token whose session made this one, or null when the person made it in another way. A
   *  revoke of that token revokes this one too (routes/access-tokens.ts). */
  parentId?: string | null;
}

export interface PatRepository {
  /** Persist a new personal access token (hash only). */
  createPat(pat: PatRecord): Promise<void>;
  /** Look up an active token by its SHA-256 hash (used on exchange). */
  getPatByHash(tokenHash: string): Promise<PatRecord | null>;
  /** Look up a token by its public id, revoked or not (the per-request check of a JWT exchanged from it). */
  getPatById(id: string): Promise<PatRecord | null>;
  /** List an owner's non-revoked tokens (never returns the raw token). `includeRevoked` lists the
   *  revoked ones too: what a token gave under its own identity outlives the token. */
  listPats(owner: string, opts?: { includeRevoked?: boolean }): Promise<PatRecord[]>;
  /** Revoke a token by id, scoped to its owner. Returns true if a token was revoked. */
  revokePat(id: string, owner: string): Promise<boolean>;
  /** Write a live token's scopes when its list is still `expected` (storage/scope-list.ts); true when
   *  written. The next exchange of the token carries them (services/scope/list-swap.ts). */
  setPatScopesIf(id: string, expected: readonly string[], next: string[]): Promise<boolean>;
  /** Update lastUsedAt on successful exchange. */
  touchPat(id: string, usedAtIso: string): Promise<void>;
}
