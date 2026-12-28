/**
 * @file src/services/moderation/target.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a report or a moderator's decision points at: the one form of the id of each kind of
 *   content, who owns it, and which content an address on this node leads to.
 *
 *   THE ID OF EACH KIND. One piece of content has one id here, because a decision is found by it
 *   (withheld.ts) and an erased account's reports are found by the identity in it (storage/erased-logs.ts):
 *     memory, file            <identity>::<key>
 *     message                 <sender>::<message id>
 *     skill, data_package     <person>::<name>
 *     knowledge               <identity>::<package id>, or the package id alone
 *     app                     <owner>/<file name>
 *     extension, cortex       its stored name
 *     agent                   its full identity
 *     account, portfolio      <name>@<node>
 *     action                  <provider>::<action id>, because two providers may use one action id
 *     board_post, organism, ai_provenance   the id of the row
 *     link                    an address that is none of the above
 *
 *   NOTHING HERE SAYS WHETHER SOMETHING EXISTS. The id is put into its form from the text alone, so a
 *   reporter learns nothing from the answer about a private record. Three are looked up: a message in the
 *   reporter's own mailbox, an action given without its provider among the public actions, and an extension
 *   or a cortex by a name that is not its stored one, among those the reporter can see (./component-target.ts).
 * @structure canonicalTargetId() · resolveTargetId() · actionProviders() · targetOfLink() · getContentOwner()
 * @usage
 *   const id = canonicalTargetId('app', 'alice@node/notes.html', config);
 *   const owner = await getContentOwner(storage, 'app', id, config.nodeId);
 * @version-history
 *   v1.1.0 — 2026-12-28 — Security review portion 85: the address of a memory record, a board post and a
 *     knowledge package is read as that content (H-10); the owner of a bare memory key is read by the exact
 *     key and not from a list of every key that starts with it (A-7).
 *   v1.0.0 — 2026-12-27 — Initial: getContentOwner moved from review.ts, with an owner for every kind; the
 *     id form of each kind and the address reading are new (consumer accounts phase 5, rows 4 and 6).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { FLAG_TARGET_TYPES } from '../../models/tool-input-vocabulary.js';
import { isValidGAII, localAccountName, ownerGhiiOf } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { servedDomain } from '../app-domains-record/registry.js';

export type TargetType = typeof FLAG_TARGET_TYPES[number];
export interface Target { type: TargetType; id: string }

/** The kinds whose id is `<identity>::<name>`, and may be written `<account>/<name>`. */
const PERSON_AND_NAME: ReadonlySet<string> = new Set(['skill', 'data_package']);

/** The id of a target in its one form. An id already in that form, and one this cannot read, is kept. */
export function canonicalTargetId(type: string, id: string, config: Pick<AimeatConfig, 'nodeId'>): string {
    const text = id.trim();
    const slash = text.indexOf('/');
    if (type === 'app' && slash > 0) return `${localAccountName(text.slice(0, slash))}/${text.slice(slash + 1)}`;
    const account = (who: string): string => (who.includes('@') ? ownerGhiiOf(who) : `${who}@${config.nodeId}`);
    if ((type === 'account' || type === 'portfolio') && text) return account(text);
    // A post may be written with its board, `<board>::<post>`.
    if (type === 'board_post' && text.includes('::')) return text.slice(text.lastIndexOf('::') + 2);
    if (PERSON_AND_NAME.has(type)) {
        const [at, width] = text.includes('::') ? [text.indexOf('::'), 2] : [slash, 1];
        if (at > 0) return `${account(text.slice(0, at))}::${text.slice(at + width)}`;
    }
    return text;
}

/** The providers of the public actions with this id. */
export async function actionProviders(storage: Pick<Storage, 'listActions'>, id: string): Promise<string[]> {
    return (await storage.listActions()).filter(a => a.id === id).map(a => a.providerGaii);
}

/**
 * canonicalTargetId, and an action given by its id alone with its provider. When several providers have a
 * public action of that id the id stays as it is: it names none of them, so nothing is decided by it.
 */
export async function resolveTargetId(storage: Pick<Storage, 'listActions'>, type: string, id: string, config: Pick<AimeatConfig, 'nodeId'>): Promise<string> {
    const text = canonicalTargetId(type, id, config);
    if (type !== 'action' || text.includes('::')) return text;
    const providers = await actionProviders(storage, text);
    return providers.length === 1 ? `${providers[0]}::${text}` : text;
}

const decoded = (part: string): string => {
    try { return decodeURIComponent(part); } catch (err) {
        // A stray % in an address a person typed is that character.
        logger.debug('moderation: a part of a reported address is not encoded text', { error: String(err) });
        return part;
    }
};

/** Addresses under `/v1/knowledge/` that are not a package. */
const KNOWLEDGE_PAGES: ReadonlySet<string> = new Set(['tab', 'import']);

/**
 * What an address of this node shows, or a `link` target when it is not one of the node's own content
 * addresses. An app's own address (`<label>.<app host>`, or a domain of its own) is read from where the
 * app is served by. `null` when the text is no web address; a person may leave the `https://` out.
 */
export async function targetOfLink(
    storage: Pick<Storage, 'getSubdomainSite'>, config: Pick<AimeatConfig, 'nodeId' | 'baseUrl' | 'appHost' | 'portfolioHost'>, link: string,
): Promise<Target | null> {
    const text = link.trim();
    const bare = /^[^\s:/?#]+\.[^\s:/?#]+(?::\d+)?(?:[/?#]|$)/.test(text);
    const full = /^\/(?!\/)/.test(text) ? `${config.baseUrl.replace(/\/+$/, '')}${text}` : bare ? `https://${text}` : text;
    if (!URL.canParse(full)) return null;
    const url = new URL(full);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    const asLink: Target = { type: 'link', id: url.toString() };
    const host = url.hostname.toLowerCase();
    const labelUnder = (parent: string | undefined): string | null => {
        const end = parent ? `.${parent.toLowerCase()}` : '';
        return end && host.endsWith(end) ? host.slice(0, -end.length) : null;
    };
    const target = (type: TargetType, id: string): Target => ({ type, id: canonicalTargetId(type, id, config) });

    const own = servedDomain(host);
    if (own) return target('app', `${own.owner}/${own.filename}`);
    const appLabel = labelUnder(config.appHost);
    if (appLabel) {
        const site = await storage.getSubdomainSite(appLabel);
        return site?.kind === 'app' ? target('app', site.target) : asLink;
    }
    const person = labelUnder(config.portfolioHost);
    if (person) return target('portfolio', person);

    const ownHosts = [config.appHost?.toLowerCase(), URL.canParse(config.baseUrl) ? new URL(config.baseUrl).hostname.toLowerCase() : undefined];
    if (!ownHosts.includes(host)) return asLink;

    const parts = url.pathname.split('/').filter(Boolean).map(decoded);
    const [version, kind, first, ...rest] = parts;
    if (version !== 'v1' || !first) return asLink;
    const tail = rest.join('/');
    if ((kind === 'apps' || kind === 'use-with-ai' || kind === 'feedback') && rest.length === 1) return target('app', `${first}/${tail}`);
    if (kind === 'pub' && tail) return target('file', `${first}::${tail}`);
    if ((kind === 'dataset' || kind === 'datapackages') && tail) return target('data_package', `${first}/${rest[0]}`);
    if (kind === 'portfolio' && rest.length === 0) return target('portfolio', first);
    if (kind === 'organisms' && rest.length === 0) return target('organism', first);
    if (kind === 'provenance' && rest.length === 0) return target('ai_provenance', first);
    // Another holder's record is read at `/v1/memory/<holder>/<key>`; without a holder in it, the address is the reader's own.
    if (kind === 'memory' && rest.length === 1 && /@|^(ext|organism|app):/.test(first)) return target('memory', `${first}::${tail}`);
    if (kind === 'boards' && rest.length === 2 && rest[0] === 'posts') return target('board_post', rest[1]!);
    if (kind === 'knowledge' && rest.length === 0 && !KNOWLEDGE_PAGES.has(first)) return target('knowledge', first);
    if (kind === 'skills' && rest.length === 0 && url.searchParams.get('owner')) return target('skill', `${url.searchParams.get('owner')}/${first}`);
    return asLink;
}

/**
 * Who owns a target: the identity (GAII, GHII or account name) of the person or agent whose content it
 * is, or null when there is none to name.
 */
export async function getContentOwner(storage: Storage, targetType: string, targetId: string, nodeId: string): Promise<string | null> {
    switch (targetType) {
        case 'memory': {
            // A flag on memory carries `${ownerGaii}::${key}` (that is what POST /v1/flags stores),
            // and until 2026-09-08 the whole string was looked up as a key, so the owner of the
            // flagged record was never found and could not appeal (e2e-appeals). A bare key is
            // still accepted and searched across every agent.
            if (targetId.includes('::')) {
                const sep = targetId.indexOf('::');
                const direct = await storage.getMemory(targetId.slice(0, sep), targetId.slice(sep + 2));
                if (direct) return direct.ownerGaii;
            }
            // The records with that exact key, in an agent's namespace; of several, always the same one.
            const holders = (await storage.getMemoryByKeysAnyOwner([targetId])).map(r => r.ownerGaii).filter(isValidGAII).sort();
            if (holders[0]) return holders[0];
            // A record a moderator deleted is not read any more, and its owner is still told and may appeal.
            return targetId.includes('::') && targetId.slice(0, targetId.indexOf('::')).includes('@') ? targetId.slice(0, targetId.indexOf('::')) : null;
        }
        case 'board_post': {
            // targetId could be "boardId::postId" or just postId
            // Try to find by iterating boards
            const boards = await storage.listBoards();
            const postId = targetId.slice(targetId.lastIndexOf('::') + (targetId.includes('::') ? 2 : 1));
            for (const board of boards) {
                const post = await storage.getPost(board.id, postId);
                if (post) return post.authorGaii;
            }
            return null;
        }
        case 'action': {
            const sep = targetId.indexOf('::');
            if (sep > 0) return targetId.slice(0, sep);
            // An id alone names somebody's action only when one provider has it.
            const named = (await storage.listActions({ includePrivate: true })).filter(a => a.id === targetId);
            return named.length === 1 ? named[0]!.providerGaii : null;
        }
        case 'agent': {
            const agent = await storage.getAgent(targetId);
            return agent ? agent.gaii : null;
        }
        case 'app': {
            const owner = targetId.split('/')[0];
            return owner ? `${localAccountName(owner)}@${nodeId}` : null;
        }
        case 'ai_provenance':
            return (await storage.getAiProvenance(targetId))?.ownerGhii ?? null;
        case 'file': case 'skill': case 'data_package': case 'message': {
            const sep = targetId.indexOf('::');
            return sep > 0 ? targetId.slice(0, sep) : null;
        }
        case 'knowledge': {
            const sep = targetId.indexOf('::');
            if (sep > 0) return targetId.slice(0, sep);
            const manifest = `packages/${targetId}/manifest`;
            return (await storage.listMemoryKeysByPrefix(manifest)).find(r => r.key === manifest)?.ownerGaii ?? null;
        }
        case 'extension':
            return withNode((await storage.getExtension(targetId))?.installedBy, nodeId);
        case 'cortex':
            return withNode((await storage.getCortexExtension(targetId))?.installedBy, nodeId);
        case 'organism': {
            const org = await storage.getOrganism(targetId);
            return withNode(org?.owners?.[0] ?? org?.creatorGhii, nodeId);
        }
        case 'account': case 'portfolio':
            return targetId.includes('@') ? targetId : null;
        default:
            return null;
    }
}

/** An owner's full identity: some rows (an organism, an extension, a cortex) keep the account name alone. */
export const withNode = (identity: string | null | undefined, nodeId: string): string | null =>
    (!identity ? null : identity.includes('@') ? identity : `${identity}@${nodeId}`);
