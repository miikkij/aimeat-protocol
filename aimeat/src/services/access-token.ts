/**
 * @file access-token.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Shared resolution for owner-created Personal Access Tokens (PATs). Maps a
 *   raw token to the identity + roles it grants (revoked/expired checked, roles re-read from
 *   the owner's CURRENT roles so a token never grants more than the owner holds). Used by the
 *   auth middleware (Bearer header), the exchange endpoint, and the PAT-backed refresh cookie.
 * @structure PAT_PREFIX; ResolvedPat; resolvePat(storage, rawToken); patParentOf; revokePatAndChildren
 *   (with the approvals of services/owner/pat-approvals.ts); revokeChildrenOf.
 * @usage import { resolvePat, PAT_PREFIX } from '../services/access-token.js'
 * @version-history
 * v1.4.0 - 2026-12-13 - revokePatAndChildren also ends what a session on each revoked token approved:
 *   an agent, an app grant, an ecosystem app (services/owner/pat-approvals.ts). Before, those approvals kept
 *   working after the person revoked the token (security review M3).
 * v1.3.1 - 2026-12-13 - revokeChildrenOf reads the list again until a pass finds no new child, so a
 *   token minted two levels down while the revoke runs is revoked too (change-prover run).
 * v1.3.0 - 2026-12-13 - A token made by a token's session records that token (patParentOf), never
 *   expires after it, and is revoked with it (revokePatAndChildren). Before, a Full token's session
 *   made Full tokens that kept working after the person revoked the first one (security review M3).
 * v1.2.1 - 2026-10-05 - The account's operator role is read with isOperatorAccount (secaudit 2026-10, C2).
 * v1.2.0 - 2026-09-26 - A PAT made before the account that now holds its owner name resolves to null,
 *   as one of a deleted or deactivated account does (auth/credential-age.ts ownerRefuses).
 * v1.1.0 - 2026-08-23 - A deactivated owner's PATs resolve to null (BR-04); the owner record was
 *   already read here, so the check costs nothing extra per request.
 * v1.0.0 - 2026-06-03 - Initial (plan 2026-06-03-agent-access-tokens).
 */
import type { Storage } from '../storage/interface.js';
import { hashToken } from './owner/session.js';
import { isOperatorAccount } from '../utils/operator-account.js';
import { ownerRefuses, recordIssuedAt } from '../auth/credential-age.js';
import { endApprovalsOfPats, type PatApprovalHooks } from './owner/pat-approvals.js';

/** Raw PATs carry this prefix so they're distinguishable from JWTs / session tokens. */
export const PAT_PREFIX = 'aimeat_pat_';

export interface ResolvedPat {
  patId: string;
  sub: string;        // JWT subject: owner name (owner/operator) or the scoped test GAII
  owner: string;      // owning GHII owner name
  roles: string[];    // ['agent'] | ['owner'] | ['owner','operator']
  scopes: string[];   // enforced scopes (agent level); [] for owner/operator
  expiresAt: string | null;
}

/**
 * Resolve a raw PAT to its granted identity, or null if missing / revoked / expired / the
 * owner no longer exists. Pure: callers decide whether to record usage (touchPat).
 */
export async function resolvePat(storage: Storage, rawToken: string): Promise<ResolvedPat | null> {
  const pat = await storage.getPatByHash(hashToken(rawToken));
  if (!pat) return null;
  if (pat.expiresAt && Date.now() >= Date.parse(pat.expiresAt)) return null;
  const ownerRecord = await storage.getOwner(pat.owner);
  // A PAT answers like a revoked one when no account holds its owner name, when the account is
  // deactivated (BR-04), and when the account was made after the PAT: the name was released and
  // registered again, and the PAT was the earlier account's (auth/credential-age.ts). The owner
  // record is read here anyway, so this check adds no read to the PAT code path.
  if (!ownerRecord || ownerRefuses(ownerRecord, recordIssuedAt(pat.createdAt))) return null;

  let sub: string;
  let roles: string[];
  let scopes: string[];
  if (pat.grantOperator) {
    sub = pat.owner;
    roles = isOperatorAccount(ownerRecord) ? ['owner', 'operator'] : ['owner'];
    scopes = [];
  } else if (pat.grantOwner) {
    sub = pat.owner;
    roles = ['owner'];
    scopes = [];
  } else {
    sub = pat.gaii;
    roles = ['agent'];
    scopes = pat.scopes;
  }

  return { patId: pat.id, sub, owner: pat.owner, roles, scopes, expiresAt: pat.expiresAt };
}

/**
 * The token a new personal access token is made under, when the session making it runs on one (a
 * raw PAT, or a JWT exchanged from one, both carry the PAT's id). The new token records it, so a
 * revoke of that token reaches the new one, and the new token never expires after it: a token made
 * from a token is a part of it, and the person who revokes the first one means all of it.
 * `expiresAt` is the new token's expiry, clamped. `refused` when that token is already gone.
 */
export async function patParentOf(
  storage: Storage, auth: { via?: string; pat?: string; owner?: string }, expiresAt: string | null,
): Promise<{ parentId: string | null; expiresAt: string | null } | { refused: true }> {
  if (auth.via !== 'pat' || !auth.pat) return { parentId: null, expiresAt };
  const parent = await storage.getPatById(auth.pat);
  if (!parent || parent.revoked || parent.owner !== auth.owner) return { refused: true };
  if (parent.expiresAt && Date.now() >= Date.parse(parent.expiresAt)) return { refused: true };
  const clamped = parent.expiresAt && (!expiresAt || Date.parse(expiresAt) > Date.parse(parent.expiresAt))
    ? parent.expiresAt : expiresAt;
  return { parentId: parent.id, expiresAt: clamped };
}

/**
 * Revoke a personal access token and every token made under it (patParentOf), at any depth. Returns
 * false when the token itself was not the owner's live token. The owner's live tokens are read once;
 * an owner holds a handful, so the walk stays in memory. After the tokens, what a session on any of
 * them approved ends too: an agent, an app grant, an ecosystem app (services/owner/pat-approvals.ts). The
 * approvals are read after every token is revoked, so each approval route's re-read of its token
 * after its write covers an approval written later.
 */
export async function revokePatAndChildren(storage: Storage, id: string, owner: string, hooks: PatApprovalHooks = {}): Promise<boolean> {
  if (!await storage.revokePat(id, owner)) return false;
  const gone = await revokeChildrenOf(storage, id, owner);
  await endApprovalsOfPats(storage, owner, gone, hooks);
  return true;
}

/**
 * Revoke the live tokens made under `id`, and theirs, without touching `id` itself. The list is read
 * again after each pass that revoked something, until a pass finds no new child: a session on a
 * child being revoked can mint a grandchild after one read, and that mint re-reads only its direct
 * parent, which may still be live at that moment. The next read finds the grandchild. Each pass
 * revokes at least one token, so the walk ends. Answers the ids of `id` and every token it revoked.
 */
export async function revokeChildrenOf(storage: Storage, id: string, owner: string): Promise<Set<string>> {
  const gone = new Set([id]);
  for (;;) {
    const fresh = (await storage.listPats(owner)).filter((p) => p.parentId && gone.has(p.parentId) && !gone.has(p.id));
    if (fresh.length === 0) return gone;
    for (const p of fresh) {
      gone.add(p.id);
      await storage.revokePat(p.id, owner);
    }
  }
}
