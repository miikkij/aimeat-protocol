/**
 * @file src/services/extension/internal/caller-scope-ask.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The refusals ctx.files.read and ctx.datapackage.publish / fail give a caller that does
 *   not hold the word the direct route asks for the same thing.
 *
 *   WHY. An app grant resolves to its owner's GHII, so authorizeRead answers `owner` for it and the
 *   publish has nothing else to refuse on: the route is where the word is asked, and an extension's
 *   call never passes the route. So the run asks it here, from the scopes of the calling credential.
 *
 *   READ asks storage:read for a file that is not public, as GET /v1/pub does. A run of the caller's OWN
 *   extension for the caller's own agent, or for an app the caller's own account published, is not
 *   asked: that is the person's own code called by the person's own programs (the rule of
 *   callerPackageReader, services/datapackage/ext-capability.ts, decided 2026-12-14). An app another
 *   account published and an ecosystem app are somebody else's code, so they are asked there too.
 *   ctx.datapackage.open and rows follow the same rule (callsOwnCode).
 *
 *   PUBLISH asks storage:write and memory:write, as POST /v1/datapackages does, in every extension: it
 *   is a write in the owner's storage, as ctx.files.write is, which asks its word in every extension.
 *
 *   The owner in person holds every word. An unattended run does not come here: it calls only its
 *   owner's own extension, with the reach services/extension/system-run.ts gives it.
 *
 *   WHAT CALLED AN EXTENSION BEFORE THIS RULE keeps working: caller-scope-keep.ts gives the words once, at
 *   the first start with the rule, to the apps, agents, ecosystem apps and access tokens that used one
 *   whose scripts ask them, and to the AI functions whose body is such an action. What is made after that
 *   start names the words itself. A new word asked here needs such a step too.
 * @structure callsOwnCode(extensionOwner, caller, callingApp) · missingWordText(…) ·
 *   callerScopeAsks(baseUrl, ext, action, caller, callingApp) → { read?, publish? }
 * @usage const asks = callerScopeAsks(config.baseUrl, ext, action.id, caller, callingApp);
 * @version-history
 *   v1.1.0 — 2026-12-26 — missingWordText: the refusal text as its own function, which ctx.person
 *     (./person-data.ts) uses for its reads. The words and the refusals here are unchanged.
 *   v1.0.2 — 2026-12-25 — An AI function in its owner's name is told which words its runAs.ownerScopes lacks.
 *   v1.0.1 — 2026-12-25 — The header names the step that keeps the callers from before the rule.
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { scopeIsCovered } from '../../../utils/scope-coverage.js';
import { permissionAskText } from '../../permission-ask.js';

/** The calling credential, as services/extension/invoke.ts holds it. */
interface AskedCaller { kind: string; gaii: string; owner: string; scopes: readonly string[] }

const READ_WORDS = ['storage:read'] as const;
const PUBLISH_WORDS = ['storage:write', 'memory:write'] as const;

/**
 * Is this the person's own extension called by the person or by a program of their own: their agent, or
 * an app their own account published? `callingApp` as in callerScopeAsks.
 */
export function callsOwnCode(extensionOwner: string, caller: { kind: string; owner: string }, callingApp: string | null): boolean {
    return extensionOwner === caller.owner
        && (caller.kind === 'owner' || caller.kind === 'agent'
            || (caller.kind === 'app' && callingApp !== null && callingApp.startsWith(`${caller.owner}/`)));
}

/**
 * What a credential without `missing` is told: an agent the permission ask with the one-press address,
 * an app, an ecosystem app and a token who adds the word. `what` completes "may not …", `after` says
 * what did not happen.
 */
export function missingWordText(
    baseUrl: string, ext: { name: string }, actionId: string, caller: Pick<AskedCaller, 'kind' | 'gaii'>, missing: readonly string[], what: string, after: string,
): string {
    const named = missing.join(' and ');
    if (caller.kind === 'agent' && !caller.gaii.includes('#')) {
        // An AI function in its owner's name: the caller is the account itself with the function's words
        // (services/ai-functions/ext-fn.ts), so there is no agent to allow anything for.
        return `This AI function may not ${what}: it runs in its owner's name, and its runAs.ownerScopes does not include ${named}. Its author publishes a new version whose runAs.ownerScopes names ${named}. ${after}`;
    }
    if (caller.kind === 'agent') {
        return permissionAskText({ baseUrl, agentGaii: caller.gaii, tool: `the extension action ${ext.name}/${actionId}`, words: [...missing] });
    }
    if (caller.kind === 'app') {
        return `This app may not ${what}: its permissions do not include ${named}. The app's author adds ${named} to the app's aimeat-scopes and publishes it again, and the person allows it when the app asks. ${after}`;
    }
    return caller.kind === 'ecosystem'
        ? `This ecosystem app may not ${what}: the person did not allow it ${named}. The person approves the app again with ${named}. ${after}`
        : `This sign-in may not ${what}: it does not include ${named}. ${after}`;
}

/**
 * The text each call is refused with, or nothing where it may go ahead. `callingApp` is the app behind
 * an app grant as `owner/file.html` (the owner a bare account name), null when no app is known.
 */
export function callerScopeAsks(
    baseUrl: string, ext: { name: string; installedBy: string }, actionId: string, caller: AskedCaller, callingApp: string | null,
): { read?: string; publish?: string } {
    if (caller.kind === 'owner') return {};
    const ask = (words: readonly string[], what: string, after: string): string | undefined => {
        const missing = words.filter(w => !scopeIsCovered([...caller.scopes], w));
        return missing.length ? missingWordText(baseUrl, ext, actionId, caller, missing, what, after) : undefined;
    };
    const read = callsOwnCode(ext.installedBy, caller, callingApp) ? undefined
        : ask(READ_WORDS, 'read a file that is not public', 'The file was not read.');
    const publish = ask(PUBLISH_WORDS, 'publish a data package in the account', 'Nothing was published.');
    return { ...(read ? { read } : {}), ...(publish ? { publish } : {}) };
}
