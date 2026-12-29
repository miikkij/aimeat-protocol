/**
 * @file src/services/upload/principal.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Is the principal a presigned upload URL was minted for still there, and is the
 *   credential that asked for it still a credential? Asked at PUT /v1/upload/:token before the body is read
 *   and again when it has arrived, and at the direct upload's POST /v1/upload/:token/complete before and
 *   after the store is asked about the object; always before anything is written.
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
 *     - one of those accounts is read only now (services/account/read-only.ts);
 *     - the credential that asked for it was signed out or revoked: its session, its app grant or its
 *       personal access token (auth/credential-revoked.ts credentialIdsRevoked, the same three reads a
 *       bearer gets). The token carries their ids (`credential`, services/upload/token.ts);
 *     - the agent no longer holds the permission word the upload needs (UPLOAD_WORDS), read from its
 *       record now as every agent request is (auth/effective-scopes.ts withCurrentScopes). An upload under
 *       its owner's name (the token's `as_owner`) needs storage:write-as-owner as well.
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
 *
 *   AN APP'S OWN SPACE. A storage token whose subject is `app:<appId>` (services/app-space/files.ts)
 *   names a space, not an account. The account asked is the app owner's, the app must still exist,
 *   the writer the token names must still write that side (app-space/access.ts principalWritesSpace),
 *   and an agent must still hold app:write (SPACE_WORDS).
 * @structure uploadPrincipalRefusal(storage, verified) → string | null · UPLOAD_WORDS · SPACE_WORDS
 * @usage
 *   const refused = await uploadPrincipalRefusal(storage, verified);
 *   if (refused) return res.status(401).json({ success: false, error: 'TOKEN_INVALID', message: refused });
 * @version-history
 *   v1.6.0 — 2026-12-30 — Asked a second time when the bytes have arrived, so each ask reads the records anew.
 *   v1.5.0 — 2026-12-30 — An upload under the owner's name (`as_owner` in the token) asks storage:write-as-owner
 *     too, so a URL minted before the owner took that word away stores nothing.
 *   v1.4.0 — 2026-12-29 — Asks whether the account is read only now (consumer accounts phase 7).
 *   v1.3.0 — 2026-12-23 — An upload an app asked for names the app's grant in the request context, so a
 *     provenance declaration on it is asked of the app (security review portion 38, F-716234f5ea).
 *   v1.2.0 — 2026-12-13 — An app space token asks the app owner's account, the app, the writer's right
 *     to the side and app:write. Before, the space's name was looked up as an account, nothing held
 *     it, and every upload address of an app space was refused
 *     (wish-sovelluksen-omaan-tilaan-voi-ladata-suuren-tiedoston-latauso).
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
import { agentHoldsWordNow } from '../../auth/effective-scopes.js';
import { OPERATOR_ADMIN_SCOPE, STORAGE_WRITE_AS_OWNER_SCOPE } from '../../utils/scope-coverage.js';
import { parseAppSpaceOwner } from '../../utils/app-id.js';
import { noteAppGrant } from '../../utils/request-context.js';
import { readOnlyRefusal } from '../account/read-only.js';
import { forgetRequestMemo } from '../request/memo.js';
import { principalWritesSpace } from '../app-space/access.js';

/** The answer a refused upload carries: what happened and what to do, in plain words. */
const GONE = 'The agent or app this upload URL was made for no longer exists, or was replaced. Nothing was stored.';
const ACCOUNT = 'The account this upload URL was made for is closed or no longer the same account. Nothing was stored.';
const SPACE_GONE = 'The app this upload URL was made for no longer exists. Nothing was stored.';
const SPACE_RIGHT = 'The writer this upload URL was made for no longer writes in this app space. Nothing was stored. '
    + 'The app\'s owner gives the right back on the app\'s page; then ask for a new upload URL.';
const READ_ONLY = 'The account this upload URL was made for is read only now. Nothing was stored. The operator of this server lets the account write again.';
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
 * An upload into an app's own space (services/app-space/files.ts) is a storage upload whose subject is
 * the space; its mint asks app:write (services/app-space/access.ts), so the PUT asks SPACE_WORDS.
 */
export const UPLOAD_WORDS: Record<VerifiedUploadToken['utype'], readonly string[]> = {
    storage: ['storage:write'],
    app: ['app:write'],
    extension: ['ext:write', OPERATOR_ADMIN_SCOPE],
    cortex: ['cortex:write'],
    skill: ['skills:write'],
    font: ['site:theme-write'],
};

/** The word an agent's write into an app's own space needs, at the mint and at the PUT. */
export const SPACE_WORDS: readonly string[] = ['app:write'];

/** The word an agent's file under its owner's name needs beside storage:write (owner_scope, the token's `as_owner`). */
const AS_OWNER_WORDS: readonly string[] = [STORAGE_WRITE_AS_OWNER_SCOPE];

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
 * Null when the upload may go on; otherwise the sentence to refuse it with (401). Uncached, for the
 * reason the bearer checks are: an owner pressing Delete, Sign out or Revoke means now.
 */
export async function uploadPrincipalRefusal(
    storage: Storage,
    verified: Pick<VerifiedUploadToken, 'sub' | 'actor' | 'iat' | 'iatMs' | 'actorIsAgent' | 'utype' | 'credential' | 'meta'>,
): Promise<string | null> {
    // Asked before the body and once more after it, in one request, whose reads of the agent and the owner
    // are otherwise answered once (services/request/memo.ts): the second time must read them as they are now.
    forgetRequestMemo();
    const issued = tokenIssuedAt(verified);
    const actor = verified.actor || verified.sub;
    const space = verified.utype === 'storage' ? parseAppSpaceOwner(verified.sub) : null;
    if (await principalGone(storage, actor, issued, verified.actorIsAgent)) return GONE;
    if (await accountGone(storage, actor, issued)) return ACCOUNT;
    if (space) {
        // The bucket is an app's space, never an account: the account asked is the app owner's, and
        // the writer is asked whether it still writes this side.
        const app = await storage.getAppIdentity(space.appId);
        if (!app) return SPACE_GONE;
        if (localAccountOf(app.ownerGhii) !== localAccountOf(actor) && await accountGone(storage, app.ownerGhii, issued)) return ACCOUNT;
        if (!(await principalWritesSpace(storage, app, actor, space.side))) return SPACE_RIGHT;
    } else if (localAccountOf(verified.sub) !== localAccountOf(actor) && await accountGone(storage, verified.sub, issued)) {
        return ACCOUNT;
    }
    // The address was made before the operator set the account to read only (services/account/read-only.ts).
    const holder = space ? (await storage.getAppIdentity(space.appId))?.ownerGhii : verified.sub;
    if (await readOnlyRefusal(storage, actor) || await readOnlyRefusal(storage, holder)) return READ_ONLY;
    if (verified.credential && await credentialIdsRevoked(verified.credential)) return SIGNED_OUT;
    const words = space ? SPACE_WORDS : UPLOAD_WORDS[verified.utype];
    if (verified.actorIsAgent && words && !(await agentHoldsWordNow(storage, actor, words))) return wordGone(words);
    // A file under the owner's name needs that word as well, as the mint asked it (stored-files/owner-target.ts).
    if (verified.actorIsAgent && verified.utype === 'storage' && verified.meta.as_owner === true
        && !(await agentHoldsWordNow(storage, actor, AS_OWNER_WORDS))) return wordGone(AS_OWNER_WORDS);
    // The PUT carries no bearer, so the request is told which app asked for the URL: what the app may
    // state about the bytes is asked of its grant as it is now (services/ai-provenance/provenance-rights.ts).
    const grant = verified.credential?.app_grant ? await storage.getAppGrant(verified.credential.app_grant) : null;
    if (grant) noteAppGrant({ owner: grant.owner, scopes: grant.scopes, app: grant.app });
    return null;
}
