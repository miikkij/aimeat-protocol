/**
 * @file src/services/extension/internal/organism-key.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What ctx.memory.set asks before it stores a key of an organism (`organism.<id>.…`), and the
 *   depth limit of a value it stores.
 *
 *   The key lands in the extension's own namespace. The organism's records are read by their key from
 *   every holder, so such a record is one of the organism's to everybody who reads there. The write is
 *   therefore held to the rule a memory write by the same caller is held to: membership, the role in the
 *   workspace, the agents' stop and policy, the scope memory:write, the archive, the declared space and
 *   its schema. A run nobody started in person (a schedule, a workflow step) stands on the place of the
 *   account it runs for, as an agent of that account does.
 *
 *   A meta record of an organism or of a workspace (the registry, the manifest, the team record) is never
 *   an extension's to store: the copy that counts is a person's or the organism's own. ctx.workspace is
 *   how an extension writes into a workspace, and the refusal says so.
 *
 *   A key such as `organism.club.members`, whose second part is neither a known organism nor shaped as
 *   the id of one, is an ordinary key of the extension.
 * @structure refuseMemorySet(deps, key, value)
 * @usage await refuseMemorySet({ storage, config, caller: deps.caller, namespace, unattended }, key, value);
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import { isOwnerInPerson, localAccountName } from '../../../utils/gaii.js';
import { JSON_MAX_DEPTH, deeperThan } from '../../../utils/json-depth.js';
import { scopeIsCovered } from '../../../utils/scope-coverage.js';
import { isKeyArchived } from '../../archive-record/state.js';
import { writerAudienceAuth } from '../../csm/readers.js';
import type { ExtensionCtx } from '../../extension-record/ctx-contract.js';
import { checkOrganismNamespaceAccess } from '../../place/namespace-access.js';
import { undeclaredSpaceForKey } from '../../place/undeclared-space.js';
import { validateMemoryWrite } from '../../schema-validator.js';

const ORGANISM_KEY = /^organism\.([^.]+)\.(.+)$/;
/** The form of an organism's id (services/organism/lifecycle.ts). */
const ORGANISM_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The organism's own meta records, and those of one workspace. */
const META_PART = /^(?:w\.[^.]+\.)?meta(?:\.|$)/;
const WAY_ON = 'An extension writes into an organism\'s workspace with ctx.workspace, as its caller; its own data goes under a key that names no organism.';

interface MemorySetDeps {
    storage: Storage;
    config: AimeatConfig;
    /** The extension's own namespace, where the record lands. */
    namespace: string;
    caller: ExtensionCtx['caller'];
    unattended?: boolean;
}

/** Throws `CODE: message` when the record may not be stored. */
export async function refuseMemorySet(deps: MemorySetDeps, key: string, value: unknown): Promise<void> {
    if (deeperThan(value)) {
        throw new Error(`VALIDATION_ERROR: a stored value may be nested at most ${JSON_MAX_DEPTH} levels deep`);
    }
    const [, organismId, part] = ORGANISM_KEY.exec(key) ?? [];
    if (!organismId || !(ORGANISM_ID.test(organismId) || await deps.storage.getOrganism(organismId))) return;
    const refuse = (code: string, message: string): never => { throw new Error(`${code}: ${message.replace(/\.?$/, '.')} ${WAY_ON}`); };

    if (META_PART.test(part)) refuse('RESERVED_KEY', `"${key}" is a record the organism keeps about itself, so an extension does not store it.`);
    const { storage, config, caller } = deps;
    const roles = deps.unattended ? [] : [...caller.roles];
    const scopes = caller.scopes ?? [];
    if (!deps.unattended && !isOwnerInPerson({ roles }) && !scopeIsCovered(scopes, 'memory:write')) {
        refuse('SCOPE_DENIED', 'Writing an organism\'s record needs the "memory:write" permission, which this session does not have.');
    }
    const refusal = await checkOrganismNamespaceAccess({ storage, config }, {
        principal: caller.gaii, owner: caller.gaii.includes('@') ? localAccountName(caller.gaii) : caller.owner, roles, scopes,
    }, key, 'write', { after: value }, { act: 'auto' });
    if (refusal) refuse(refusal.code, refusal.message);
    const archived = await isKeyArchived(storage, key);
    if (archived.archived) refuse('ARCHIVED', `This ${archived.level} is archived (read-only).`);
    const undeclared = await undeclaredSpaceForKey(storage, key);
    if (undeclared) refuse(undeclared.code, undeclared.message);
    const valid = await validateMemoryWrite(key, value, storage, undefined, writerAudienceAuth(caller.gaii, deps.namespace), deps.namespace);
    if (!valid.valid) refuse('SCHEMA_VALIDATION_FAILED', `The value does not match the schema for this key: ${(valid.errors ?? []).map(e => e.message).join('; ').slice(0, 500)}.`);
}
