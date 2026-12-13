/**
 * @file src/services/upload/principal.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Is the principal a presigned upload URL was minted for still there, and is the
 *   credential that asked for it still a credential? Asked at PUT /v1/upload/:token and at the direct
 *   upload's POST /v1/upload/:token/complete before anything is written.
 *
 *   An upload token is a credential the PUT verifies itself, so it never passes the per-request
 *   revocation check every bearer passes (auth/credential-revoked.ts credentialRevoked). Without this
 *   an agent the owner deleted kept writing through a URL it minted earlier, for up to the token's
 *   hour, and stored the file under the deleted agent's GAII (secaudit 2026-10,
 *   PUT-v1-upload:no-live-principal-recheck). The questions are the ones credentialRevoked asks, minus
 *   the raw-token blacklist (the PUT carries no bearer):
 *     - its agent is gone: the agent the token was minted for has no record now, or its record is
 *       newer than the token (the name was released and registered again);
 *     - its ecosystem app is gone: no record, not active, or newer than the token;
 *     - its account refuses it: no account holds the name, the account is deactivated, or the
 *       account is newer than the token. Asked of the principal's account and, when the URL lands in
 *       another account's bucket (a shared app publish), of that account too;
 *     - the credential that asked for it was signed out or revoked: its session, its app grant or its
 *       personal access token (auth/credential-revoked.ts credentialIdsRevoked, the same three reads a
 *       bearer gets). The token carries their ids (`credential`, services/upload/token.ts);
 *     - the agent no longer holds the permission word the upload needs (UPLOAD_WORDS), read from its
 *       record now as every agent request is (auth/effective-scopes.ts withCurrentScopes).
 *
 *   WHO IS NOT ASKED. A visitor from another node names no account of this node, so the account
 *   question is not asked of it (its home node answers for it). A principal with a `#` that named no
 *   agent record at the mint (a scoped personal access token, an app) is asked neither the agent nor
 *   the word question; the token says which it was (`actor_agent`, services/upload/token.ts). A token
 *   minted before 2026-10-20 carries no `actor_agent`, so a missing agent record passes for it, but a
 *   record newer than it is still refused. A token minted before 2026-12-13, outside an HTTP request,
 *   or by a credential that names no session, grant or PAT (an MCP OAuth token, an owner-key token)
 *   carries no credential ids, so the sign-out question is not asked of it: it works as before and
 *   lives an hour at most.
 * @structure uploadPrincipalRefusal(storage, verified) → string | null · UPLOAD_WORDS
 * @usage
 *   const refused = await uploadPrincipalRefusal(storage, verified);
 *   if (refused) return res.status(401).json({ success: false, error: 'TOKEN_INVALID', message: refused });
 * @version-history
 *   v1.1.0 — 2026-12-13 — Asks whether the session, app grant or personal access token that asked for
 *     the URL was signed out or revoked, and whether an agent still holds the upload's permission word
 *     (f-portionm2-presign-after-revoke).
 *   v1.0.0 — 2026-10-20 — Initial (secaudit 2026-10, PUT-v1-upload:no-live-principal-recheck).
 */
import type { Storage } from '../../storage/interface.js';
import type { VerifiedUploadToken } from './token.js';
import { isGEAI, localAccountOf } from '../../utils/gaii.js';
import { madeAfter, ownerRefuses, tokenIssuedAt, type IssuedAt } from '../../auth/credential-age.js';
import { credentialIdsRevoked } from '../../auth/credential-revoked.js';
import { withCurrentScopes } from '../../auth/effective-scopes.js';
import { scopeIsCovered, OPERATOR_ADMIN_SCOPE } from '../../utils/scope-coverage.js';

/** The answer a refused upload carries: what happened and what to do, in plain words. */
const GONE = 'The agent or app this upload URL was made for no longer exists, or was replaced. Nothing was stored.';
const ACCOUNT = 'The account this upload URL was made for is closed or no longer the same account. Nothing was stored.';
const SIGNED_OUT = 'The sign-in or access token this upload URL was made with was signed out or revoked. Nothing was stored. Sign in again and ask for a new upload URL.';
const wordGone = (words: readonly string[]) =>
    `The agent this upload URL was made for no longer has the ${words.join(' or ')} permission. Nothing was stored. `
    + 'Its owner can give the permission back on the agent\'s page; then ask for a new upload URL.';

/**
 * The permission words an agent's mint of each upload type asks (any one of them admits), so the PUT
 * asks the same of the agent's record now:
 *   storage   — POST /v1/storage, POST /v1/memory/files, aimeat_storage_upload: storage:write
 *   app       — POST /v1/apps, aimeat_app_publish: app:write
 *   extension — POST /v1/extensions, aimeat_extension_install: ext:write, or the operator's agent
 *               (routes/extensions/permissions.ts hasExtWritePermission)
 *   cortex    — POST /v1/cortex, aimeat_cortex_install: cortex:write
 *   skill     — aimeat_skill_publish: skills:write
 *   font      — PUT /v1/themes/fonts/:family, aimeat_theme_font_save: the operator's agent holding
 *               site:theme-write (services/themes/service.ts callerIsOperator)
 * An app space upload (services/app-space/files.ts) is minted for the app's space, not for an agent,
 * so it is not asked.
 */
export const UPLOAD_WORDS: Record<VerifiedUploadToken['utype'], readonly string[]> = {
    storage: ['storage:write'],
    app: ['app:write'],
    extension: ['ext:write', OPERATOR_ADMIN_SCOPE],
    cortex: ['cortex:write'],
    skill: ['skills:write'],
    font: ['site:theme-write'],
};

/** Is the agent or ecosystem app `principal` gone, as of a token issued at `issued`? */
async function principalGone(
    storage: Storage, principal: string, issued: IssuedAt | null, wasAgent: boolean,
): Promise<boolean> {
    if (!principal.includes('#')) return false;
    if (isGEAI(principal)) {
        const app = await storage.getEcosystemApp(principal);
        return !app || app.status !== 'active' || madeAfter(app.createdAt, issued);
    }
    const agent = await storage.getAgent(principal);
    if (!agent) return wasAgent;
    return madeAfter(agent.createdAt, issued);
}

/** Does the account `identity` names on this node refuse a token issued at `issued`? */
async function accountGone(storage: Storage, identity: string, issued: IssuedAt | null): Promise<boolean> {
    const account = localAccountOf(identity);
    if (!account) return false;
    return ownerRefuses(await storage.getOwner(account), issued);
}

/**
 * Does the agent `gaii` still hold one of `words`? Its record's list as every agent request reads it
 * now (withCurrentScopes: the record, an operator service's private read, an organisation's ceiling).
 */
async function agentHoldsWord(storage: Storage, gaii: string, words: readonly string[]): Promise<boolean> {
    const agent = await storage.getAgent(gaii);
    if (!agent) return false;
    const now = await withCurrentScopes(storage, {
        sub: gaii, owner: agent.owner, node: '', roles: ['agent'], exp: 0, scopes: agent.defaultScopes ?? [],
    });
    return words.some((w) => scopeIsCovered(now.scopes, w));
}

/**
 * Null when the upload may go on; otherwise the sentence to refuse it with (401). Uncached, for the
 * reason the bearer checks are: an owner pressing Delete, Sign out or Revoke means now.
 */
export async function uploadPrincipalRefusal(
    storage: Storage,
    verified: Pick<VerifiedUploadToken, 'sub' | 'actor' | 'iat' | 'iatMs' | 'actorIsAgent' | 'utype' | 'credential'>,
): Promise<string | null> {
    const issued = tokenIssuedAt(verified);
    const actor = verified.actor || verified.sub;
    if (await principalGone(storage, actor, issued, verified.actorIsAgent)) return GONE;
    if (await accountGone(storage, actor, issued)) return ACCOUNT;
    if (localAccountOf(verified.sub) !== localAccountOf(actor) && await accountGone(storage, verified.sub, issued)) return ACCOUNT;
    if (verified.credential && await credentialIdsRevoked(verified.credential)) return SIGNED_OUT;
    const words = UPLOAD_WORDS[verified.utype];
    if (verified.actorIsAgent && words && !(await agentHoldsWord(storage, actor, words))) return wordGone(words);
    return null;
}
