/**
 * @file src/services/moderation/accounts-behind.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whose content a decision is about, when the target or its holder is no account's own name:
 *   the accounts of this node behind it, and whether the node holds it itself. Every decision path asks this
 *   one function (review.ts outsideModerator): a decision on a report, on an appeal, and an act against the
 *   content (services/content-review/decide.ts).
 *
 *     ext:<name>[.<instance>]     the account that installed the extension, and the one that made the instance
 *     organism:<id>               who wrote the record; without a named writer, every owner of the organism
 *     an organism itself          every owner of it
 *     app:<app id>                the owner of the app
 *     anything else               the account in the identity, an agent's or an app's owner included
 *
 *   THE NODE HOLDS IT ITSELF when no account can: a service namespace (`svc:`), a reserved name such as
 *   `system` that no owner row has, a name that no account can have (`__link_invites__`), and the memory of an
 *   extension or an app that has no owner left. Such content is an operator's to read and to decide about.
 * @structure BehindTarget · accountsBehind()
 * @usage const { accounts, node } = await accountsBehind(storage, { type, id }, contentOwner, config.nodeId);
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (security review portion 85, A-1 and A-6).
 */
import type { Storage } from '../../storage/interface.js';
import { isErasedPartyPseudonym } from '../../storage/erased-party.js';
import { ANONYMOUS_ACCOUNT } from '../../auth/anonymous-principal.js';
import { parseAppSpaceOwner } from '../../utils/app-id.js';
import { localAccountOf, ownerGhiiOf, validateOwnerName } from '../../utils/gaii.js';
import { isNodeSeedLock } from '../../utils/node-seed-lock.js';
import { isServiceNamespace } from '../../utils/service-namespace.js';
import { isAnOrganismNamespace, recordWriter } from '../place/own-namespace.js';
import { organismOwners } from '../place/owners.js';

/** `accounts`: account names of this node. `node`: no account holds it, the node does. */
export interface BehindTarget { accounts: string[]; node: boolean }

const EXTENSION = 'ext:';
const THE_NODE: BehindTarget = { accounts: [], node: true };
const NOBODY: BehindTarget = { accounts: [], node: false };

/** The accounts an extension's memory is about: who installed the extension, and who made the instance. */
async function behindExtension(storage: Storage, holder: string): Promise<BehindTarget> {
    const name = holder.slice(EXTENSION.length);
    const dot = name.lastIndexOf('.');
    const [extName, instanceId] = await storage.getExtension(name) || dot < 0 ? [name, null] : [name.slice(0, dot), name.slice(dot + 1)];
    const ext = await storage.getExtension(extName);
    if (!ext?.installedBy) return THE_NODE;
    const installed = await behindIdentity(storage, ext.installedBy);
    const instance = instanceId ? await storage.getExtensionInstance(extName, instanceId) : null;
    const made = instance?.createdBy ? await behindIdentity(storage, instance.createdBy) : NOBODY;
    return { accounts: [...new Set([...installed.accounts, ...made.accounts])], node: installed.node };
}

/** The account in an identity, or the node when no account can have that name. */
async function behindIdentity(storage: Storage, identity: string): Promise<BehindTarget> {
    const name = localAccountOf(identity.includes('@') ? ownerGhiiOf(identity) : identity);
    if (isNodeSeedLock(identity) || isServiceNamespace(identity)) return THE_NODE;
    // A person who was erased, and an account of another node: somebody's content, and no account here.
    if (!name || isErasedPartyPseudonym(identity)) return NOBODY;
    if (validateOwnerName(name) !== null && name !== ANONYMOUS_ACCOUNT && !(await storage.getOwner(name))) return THE_NODE;
    return { accounts: [name], node: false };
}

/** Every account whose content a target is. `owner` is the identity that holds it, or null when nobody does. */
export async function accountsBehind(storage: Storage, target: { type: string; id: string }, owner: string | null, nodeId: string): Promise<BehindTarget> {
    const all = async (identities: string[]): Promise<BehindTarget> => {
        const found = await Promise.all(identities.map(one => behindIdentity(storage, one)));
        return { accounts: [...new Set(found.flatMap(f => f.accounts))], node: found.length > 0 && found.every(f => f.node) };
    };
    const ownersOf = async (organismId: string): Promise<BehindTarget> => {
        const org = await storage.getOrganism(organismId);
        return org ? all(organismOwners(org)) : NOBODY;
    };
    if (target.type === 'organism') return ownersOf(target.id);
    // A record that is gone still names its holder in the id.
    const sep = target.type === 'memory' || target.type === 'file' ? target.id.indexOf('::') : -1;
    owner ??= sep > 0 ? target.id.slice(0, sep) : null;
    if (!owner) return NOBODY;
    // A holder that is no account is also given with the node's id after it (./target.ts withNode).
    const holder = owner.endsWith(`@${nodeId}`) ? owner.slice(0, -nodeId.length - 1) : owner;
    if (isServiceNamespace(holder)) return THE_NODE;
    if (holder.startsWith(EXTENSION)) return behindExtension(storage, holder);
    const space = parseAppSpaceOwner(holder);
    if (space) {
        const app = await storage.getAppIdentity(space.appId);
        return app ? behindIdentity(storage, app.ownerGhii) : THE_NODE;
    }
    if (isAnOrganismNamespace(holder)) {
        const record = target.type === 'memory' && sep > 0 ? await storage.getMemory(holder, target.id.slice(sep + 2)) : null;
        const writer = record ? recordWriter(record) : holder;
        return isAnOrganismNamespace(writer) ? ownersOf(holder.slice(holder.indexOf(':') + 1)) : behindIdentity(storage, writer);
    }
    return behindIdentity(storage, owner);
}
