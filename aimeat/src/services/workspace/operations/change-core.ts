/**
 * @file src/services/workspace/operations/change-core.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The parts of a member's change to a workspace that both of its roads share: the road
 *   that writes it at once (services/workspace/member-changes.ts) and the road that writes it when an
 *   admin approves a suggestion (services/workspace/operations/suggestions.ts). Who the caller is to the
 *   workspace, what a valid change is, and the write itself, which always goes into the copy of the
 *   record that counts (services/workspace/meta.ts), under the identity that already holds it, with
 *   the member's full identity and the time stamped on the change. Never into a copy of the member's
 *   own: a memory key is unique per owner, so a member's own copy would sit beside the workspace's
 *   record and change nothing anybody reads.
 *
 *   WHO MAY CHANGE. The workspace's creator and an organism creator or admin are its managers: their
 *   change is written at once, as it always was on the update path. Any other member needs the
 *   contributor role the creator grants (services/place/roles.ts), the same role that lets them
 *   write the workspace's content; a viewer reads and does not change. An agent attached to the
 *   organism works in the organism's shared area and never in a workspace, as the namespace rule
 *   already says (services/place/namespace-access.ts).
 * @structure
 *   - ChangeCaller, ChangeDeps, ChangeRefusal, refusal(), isRefusal()
 *   - ORGANISM_ID_UNKNOWN, organismHiddenFrom() — whether the organism answers this caller as a missing one
 *   - workspaceStanding() — the caller's place in one workspace, and the workspace's rule
 *   - refuseUnlessMayChange() — manager or contributor, or the refusal that says how to become one
 *   - validateSpaceRequest() — the spaces and schemas a caller sent, checked
 *   - newSpacesOf() — which of them the manifest that counts does not have yet (read-only)
 *   - applySpaces() — the spaces joined to the manifest that counts, schemas locked for the new ones
 *   - resolveDocumentSpace(), readSections(), writeSections() — one document space's section index
 *   - existingDocIds() — which of some document ids still name a record in the space
 * @usage
 *   const standing = await workspaceStanding(deps, caller, orgId, ws);
 *   if (isRefusal(standing)) return standing;
 * @version-history
 *   2026-12-30 — applySpaces refuses a space past the workspace's limit of active ones (413 QUOTA_EXCEEDED;
 *     services/place/space-room.ts; Jouni, 2026-12-30).
 *   2026-12-28 — organismHiddenFrom: a private organism answers a caller with no relation to it as a missing
 *     one, here and in space-extensions.ts and suggestions.ts (security review portion 87).
 *   2026-12-26 — applySpaces asks whether the organism has room for the locks before it writes (413
 *     QUOTA_EXCEEDED; services/place/lock-room.ts; security review portion 72, F-7e4aeccbbb).
 *   2026-12-26 — applySpaces locks a schema through storeSpaceLocks: the holder is the one the workspace
 *     has when the lock is written (security review portion 59).
 *   2026-12-24 — applySpaces asks the agent policy: where the rule on structure changes is on, an agent's
 *     new space was written without the approval.
 *   2026-12-17 — validateSpaceRequest refuses a space's schema whose pattern has a shape that can take
 *     exponential time (SCHEMA_PATTERN_UNSAFE, secaudit 2026-12, portion 25, F-266b9b6454).
 *   2026-12-16 — writeSections keeps the former places of deleted documents (sections.ts FormerPlace)
 *     in the index record, those within the bin's grace window, and changes them with `places` on the
 *     same version (wish-a-restored-workspace-document-returns-to-its-place-in-its-se). existingDocIds
 *     takes `history`: false leaves `.version.N` rows out, for the unfiling after a delete.
 *   2026-12-13 — applySpaces locks a schema only after the manifest write has landed, and only for the
 *     namespaces that write added; a schema for a space whose namespace lies inside a declared space,
 *     or holds one, is refused, because it would decide that space's records (security audit
 *     2026-12-13, F-507363d759, F-0603899583 and F-9282ec28e8). newSpacesOf names the request entries
 *     the union took, by name and namespace together.
 *   2026-12-13 — applySpaces and writeSections write on the version they read, and make the change
 *     again on the record as it is when another change came first; writeSections takes the change as
 *     a function of the index it reads and answers the index written (coherence review 2026-12-13, C5).
 *   2026-12-05 — A space's schema lock is held where the workspace is held: by the organism's own
 *     namespace for a workspace the organism holds itself (services/place/own-namespace.ts).
 *   2026-11-10 — workspaceStanding refuses an attached agent only when its owner is not an active
 *     member (attachedAsParticipant takes the membership); an active member's attached agent stands
 *     where its owner stands.
 *   2026-11-04 — No value scan for a storage without listMemoryKeysByPrefix: it is required on Storage
 *     (codebase analysis 2026-11-03, item D-e).
 *   2026-11-01 — existingDocIds reads a page's id from the end of its key (recordRowAt), so a page
 *     whose id holds a dot counts as present; it read as gone, and unfiling it passed as housekeeping
 *     (secaudit2026oct31w2 round 10b, dotted record ids).
 *   v1.1.0 — 2026-10-13 — ChangeCaller carries the session's scopes, and applySpaces takes the
 *     caller and compares the manifest before and after with fenceChangeRefusal
 *     (services/place/fenced-space.ts) before it locks a schema or writes: every code path that writes a
 *     manifest makes that comparison since the list of a fenced space became protected (ruled by the
 *     developer on 2026-10-13).
 *   2026-09-28 — An agent listed by an organism that admits only listed agents is a member's agent here, not an attached participant.
 *   v1.0.0 — 2026-09-25 — Initial: the member change doors (workspace actions for plain members).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage, MemoryRecord, OrganismRecord } from '../../../storage/interface.js';
import { readMemberChangeRule, unionObjectTypes, writeWorkspaceMetaRecord, WorkspaceMetaError, type MemberChangeRule } from '../meta.js';
import { findWorkspaceRegistration, readWorkspaceMetaRecord, isMemoryBackedSpace } from '../../place/meta-read.js';
import { listWorkspaceMemberRoles } from '../../place/roles.js';
import { archivedRefusal } from './write-guards.js';
import { isPlatformWorkspaceNamespace } from '../../place/undeclared-space.js';
import { validateMemoryWrite } from '../../schema-validator.js';
import { readStoredSections, readFormerPlaces, keepFormerPlaces, type Section, type FormerPlaces } from './sections.js';
import { recordRowAt } from '../../place/record-key.js';
import { storeSpaceLocks } from '../internal/space-locks.js';
import { lockRoom, organismLockRefusal } from '../../place/lock-room.js';
import { activeSpacesRefusal } from '../../place/space-room.js';
import { lockBytes, lockRowKey } from '../../../storage/schema-lock-size.js';
import { attachedAsParticipant } from '../../place/agent-access.js';
import { knownOrganism } from '../../place/known-to.js';
import { fenceChangeRefusal } from '../../place/fenced-space.js';
import { workspaceHolder } from '../../place/own-namespace.js';
import { agentPolicyChangeHold } from '../../place/agent-policy-set.js';
import { CAS_ATTEMPTS } from '../../record-cas.js';
import { schemaPatternRefusal } from '../../../utils/schema-pattern.js';

/**
 * Who is asking, in the terms the rules decide on. `principal` is the full identity (GHII or GAII).
 * `scopes` are the session's scope words: the fenced-space rule reads them when a change writes the
 * manifest (services/place/fenced-space.ts). A caller built without them is read as holding none.
 */
export interface ChangeCaller { principal: string; owner: string; roles: string[]; scopes?: readonly string[] }

/** What every function here needs. `now` is the clock, so a test can move it. */
export interface ChangeDeps { storage: Storage; config: AimeatConfig; now?: () => Date }

/** A refusal, with the status and code the HTTP door sends for it. */
export interface ChangeRefusal { ok: false; status: number; code: string; message: string; details?: Record<string, unknown> }

export const refusal = (status: number, code: string, message: string, details?: Record<string, unknown>): ChangeRefusal =>
    ({ ok: false, status, code, message, ...(details ? { details } : {}) });

export function isRefusal(x: unknown): x is ChangeRefusal {
    return !!x && typeof x === 'object' && (x as { ok?: unknown }).ok === false;
}

export const nowOf = (deps: ChangeDeps): Date => (deps.now ? deps.now() : new Date());

const wsRoot = (orgId: string, ws: string) => `organism.${orgId}.w.${ws}`;

/** The caller's place in one workspace, and the rule the workspace has set for its members. */
export interface WorkspaceStanding {
    organism: OrganismRecord;
    /** The workspace creator's bare account name, as the registry names it. */
    creator: string;
    /** The identity that registered the workspace: where a meta record goes when none exists yet. */
    registrarGaii: string;
    wsName: string;
    role: 'creator' | 'admin' | 'member';
    /** The workspace creator, or an organism creator or admin. */
    manager: boolean;
    /** Holds the contributor role, or is a manager. */
    contributor: boolean;
    rule: MemberChangeRule;
}

/** The sentence of an organism that is not there, and of a private one the caller has no relation to. */
export const ORGANISM_ID_UNKNOWN = 'Organism not found. Check the id with aimeat_organism_list.';

/**
 * Must this caller meet the organism as a missing one? An active member is answered without a further
 * read; for anybody else services/place/known-to.ts decides.
 */
export async function organismHiddenFrom(
    storage: Storage, orgId: string, caller: Pick<ChangeCaller, 'principal' | 'owner'>, membership: { status: string } | null | undefined,
): Promise<boolean> {
    return membership?.status !== 'active' && !(await knownOrganism(storage, orgId, { principal: caller.principal, owner: caller.owner }));
}

/**
 * Where the caller stands in one workspace. Refuses what no member change could get past: an
 * organism that is not there, a caller who is not an active member (or is an agent attached to the
 * organism), a workspace nobody registered, and an archived one. Whether the caller may CHANGE the
 * workspace is refuseUnlessMayChange()'s question, asked separately, because the approver's side asks
 * it of somebody else.
 */
export async function workspaceStanding(
    deps: ChangeDeps, caller: ChangeCaller, orgId: string, ws: string,
): Promise<WorkspaceStanding | ChangeRefusal> {
    const { storage, config } = deps;
    const organism = await storage.getOrganism(orgId);
    const membership = caller.owner ? await storage.getMembership(orgId, caller.owner) : null;
    if (!organism || await organismHiddenFrom(storage, orgId, caller, membership)) return refusal(404, 'NOT_FOUND', ORGANISM_ID_UNKNOWN);
    // An attached agent of an active member acts with the member's rights (attachedAsParticipant).
    if (attachedAsParticipant(organism, caller.principal, membership)) {
        return refusal(403, 'ACCESS_DENIED', 'This agent is attached to the organism, but its owner is not an active member, so it works in the organism\'s shared area and does not change a workspace. Its owner joins the organism first; then the change is made as that member.');
    }
    if (!membership || membership.status !== 'active') {
        return refusal(403, 'ACCESS_DENIED', 'You are not an active member of this organism. Join it first, then ask the workspace creator for access.');
    }
    const registration = await findWorkspaceRegistration(storage, orgId, ws);
    if (!registration) return refusal(404, 'NOT_FOUND', `Workspace ${ws} not found in this organism. Check the id with aimeat_workspace_list.`);
    const archived = await archivedRefusal(storage, `${wsRoot(orgId, ws)}.`);
    if (archived) return refusal(409, 'ARCHIVED', archived);
    const role = membership.role as WorkspaceStanding['role'];
    const manager = role === 'creator' || role === 'admin' || registration.creator === caller.owner;
    let contributor = manager;
    if (!manager) {
        const roles = await listWorkspaceMemberRoles(storage, config, { creatorGhii: `${registration.creator}@${config.nodeId}`, orgId, ws });
        contributor = roles.get(caller.owner)?.role === 'contributor';
    }
    return {
        organism, creator: registration.creator, registrarGaii: registration.record.ownerGaii,
        wsName: registration.entry.name ?? ws, role, manager, contributor,
        rule: await readMemberChangeRule(storage, orgId, ws, config.nodeId),
    };
}

/** A manager or a contributor may change the workspace; anyone else is told how to become one. */
export function refuseUnlessMayChange(standing: WorkspaceStanding): ChangeRefusal | null {
    if (standing.manager || standing.contributor) return null;
    return refusal(403, 'ACCESS_DENIED',
        `You cannot change this workspace: its creator ${standing.creator} has not given you the contributor role. Ask for it with aimeat_workspace_access, or from the workspace page.`);
}

/** How many spaces one change may add, and how large a schema one of them may lock. */
export const MAX_SPACES_PER_CHANGE = 20;
export const MAX_SCHEMA_CHARS = 100_000;
const NAMESPACE = /^[A-Za-z0-9_-]{1,60}(\.[A-Za-z0-9_-]{1,60}){0,4}$/;
/** Fields the node writes on a space it adds for a member; a caller cannot send them. */
const STAMP_FIELDS = ['addedBy', 'addedAt', 'approvedBy', 'suggestion'];

export interface SpaceRequest {
    spaces: Array<Record<string, unknown>>;
    /** Namespace → JSON Schema, only for the spaces in `spaces`. */
    schemas: Record<string, Record<string, unknown>>;
}

/**
 * The spaces a caller asks to add, checked before anything is looked up. A space needs a name and a
 * namespace; the namespace is the dotted key segment its records live under and may not be one the
 * platform keeps for itself (`meta`, `skills`, `access`). A schema may be sent only for a namespace
 * being added in the same change, which is what keeps a member from replacing the lock on a space
 * that already holds somebody's records.
 */
export function validateSpaceRequest(rawSpaces: unknown, rawSchemas: unknown): SpaceRequest | { error: string } {
    const list = Array.isArray(rawSpaces) ? rawSpaces : (rawSpaces && typeof rawSpaces === 'object' ? [rawSpaces] : null);
    if (!list || !list.length) return { error: 'Send the space to add: { name, namespace, mode } (mode "document" for pages, "records" for a list), or a list of them.' };
    if (list.length > MAX_SPACES_PER_CHANGE) return { error: `One change adds at most ${MAX_SPACES_PER_CHANGE} spaces; this one has ${list.length}.` };
    const spaces: Array<Record<string, unknown>> = [];
    for (const [i, raw] of list.entries()) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: `spaces[${i}] is not a space object.` };
        const ot = { ...(raw as Record<string, unknown>) };
        for (const f of STAMP_FIELDS) delete ot[f];
        const name = typeof ot.name === 'string' ? ot.name.trim() : '';
        if (!name || name.length > 100) return { error: `spaces[${i}] needs a name of 1 to 100 characters.` };
        const ns = typeof ot.namespace === 'string' ? ot.namespace.trim() : '';
        if (!NAMESPACE.test(ns)) return { error: `spaces[${i}] needs a namespace of letters, digits, '-' or '_', in up to five dot-separated parts, such as "shared.notes".` };
        if (isPlatformWorkspaceNamespace(ns)) return { error: `spaces[${i}]: "${ns}" begins with a name the platform keeps for itself (meta, skills, access). Choose another, such as "shared.${ns.split('.').pop()}".` };
        spaces.push({ ...ot, name, namespace: ns });
    }
    const schemas: Record<string, Record<string, unknown>> = {};
    if (rawSchemas !== undefined && rawSchemas !== null) {
        if (typeof rawSchemas !== 'object' || Array.isArray(rawSchemas)) return { error: 'schemas is a map of namespace to JSON Schema.' };
        const adding = new Set(spaces.map(s => s.namespace as string));
        for (const [ns, schema] of Object.entries(rawSchemas as Record<string, unknown>)) {
            if (!adding.has(ns)) return { error: `A schema was sent for "${ns}", which this change does not add. A schema goes only with a space added in the same change.` };
            if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return { error: `The schema for "${ns}" must be a JSON Schema object.` };
            if (JSON.stringify(schema).length > MAX_SCHEMA_CHARS) return { error: `The schema for "${ns}" is larger than ${MAX_SCHEMA_CHARS} characters.` };
            // Every member's write runs the schema's patterns (F-266b9b6454): a shape that can take
            // exponential time is refused here, with its reason (utils/schema-pattern.ts).
            const unsafe = schemaPatternRefusal(schema, `The schema for "${ns}"`);
            if (unsafe) return { error: `${unsafe.code}: ${unsafe.message}` };
            schemas[ns] = schema as Record<string, unknown>;
        }
    }
    return { spaces, schemas };
}

/** A space as one string, name and namespace together, to match a request entry with a manifest entry. */
const spaceId = (s: Record<string, unknown>): string => `${String(s.name)}\u0000${String(s.namespace)}`;

/**
 * The manifest entries a union added: unionObjectTypes copies the current entries and appends the ones
 * it takes, so they are the ones past the current list's length. Read from the union rather than from
 * the request, because a request entry whose name matches an added space may carry another namespace.
 */
function addedSpacesOf(current: unknown[] | undefined, union: { objectTypes: Array<Record<string, unknown>> }): Array<Record<string, unknown>> {
    return union.objectTypes.slice((current ?? []).length);
}

/**
 * A schema is locked only for a space whose records are its own. A namespace that continues a
 * declared one (`notes.doc-1` beside `notes`), or that a declared one continues (`notes` beside
 * `notes.old`), shares its key prefix with that space, and the longest-prefix lock decides every
 * record under it: a schema sent with it would govern records the other space already holds, which is
 * what "a schema goes only with a space added in the same change" is there to prevent (security audit
 * 2026-12-13, F-9282ec28e8). The space itself is still added when it comes without a schema.
 */
function nestedSchemaRefusal(
    current: Array<Record<string, unknown>> | undefined,
    union: { objectTypes: Array<Record<string, unknown>> },
    request: SpaceRequest,
): ChangeRefusal | null {
    const declared = (current ?? []).map(o => o?.namespace).filter((n): n is string => typeof n === 'string' && !!n);
    for (const ot of addedSpacesOf(current, union)) {
        const ns = String(ot.namespace);
        if (!request.schemas[ns]) continue;
        const other = declared.find(d => d !== ns && (ns.startsWith(`${d}.`) || d.startsWith(`${ns}.`)));
        if (other) {
            return refusal(400, 'INVALID_SPACE',
                `A schema goes only with a space whose records are its own, and "${ns}" shares its records' keys with the space "${other}" this workspace already has, so its schema would decide that space's records too. Add the space without a schema, or choose a namespace outside "${other}".`,
                { namespace: ns, overlaps: other });
        }
    }
    return null;
}

/**
 * Which of the requested spaces the manifest that counts does not have yet: the part of a request
 * that would change anything. Read-only; the write is applySpaces().
 */
export async function newSpacesOf(
    deps: ChangeDeps, orgId: string, ws: string, request: SpaceRequest,
): Promise<{ fresh: Array<Record<string, unknown>>; skipped: string[] } | ChangeRefusal> {
    const man = await readWorkspaceMetaRecord(deps.storage, orgId, ws, 'meta.manifest', deps.config.nodeId);
    const value = man?.value && typeof man.value === 'object' && !Array.isArray(man.value) ? man.value as Record<string, unknown> : null;
    if (!value || !Array.isArray(value.objectTypes)) {
        return refusal(409, 'NO_STRUCTURE', 'This workspace has no structure yet, so there is nothing to add a space to. Its creator sets it up first.');
    }
    try {
        const union = unionObjectTypes(value, request.spaces);
        const nested = nestedSchemaRefusal(value.objectTypes as Array<Record<string, unknown>>, union, request);
        if (nested) return nested;
        const added = new Set(addedSpacesOf(value.objectTypes as unknown[], union).map(spaceId));
        return { fresh: request.spaces.filter(s => added.has(spaceId(s))), skipped: union.skipped };
    } catch (e) {
        if (e instanceof WorkspaceMetaError) return refusal(400, 'INVALID_SPACE', e.message);
        throw e;
    }
}

/**
 * Join spaces to the manifest that counts, and lock the schemas sent for the ones this adds. Spaces
 * whose name or namespace already exists are skipped, so running the same change twice adds nothing
 * the second time. A schema is locked only where no lock exists yet. `stamp` goes on every space this
 * adds: who added it, when, and who approved it when it came through a suggestion.
 *
 * `caller` is the session whose request writes the manifest: the member on the direct path, the
 * approver on the suggestion path. The manifest is compared before and after with the fenced-space
 * rule's fenceChangeRefusal, as every code path that writes a manifest does. The union joins object
 * types and changes none, so the comparison refuses nothing today; it holds if the union ever does
 * more.
 */
export async function applySpaces(
    deps: ChangeDeps,
    args: { orgId: string; ws: string; request: SpaceRequest; stamp: Record<string, unknown>; caller: ChangeCaller },
): Promise<{ added: string[]; skipped: string[] } | ChangeRefusal> {
    const { storage, config } = deps;
    const { orgId, ws, request, stamp, caller } = args;
    const root = wsRoot(orgId, ws);
    // The manifest is written on the version read here; when another change lands between the read
    // and the write, the union is made again on the manifest as it is then. Two spaces added at the
    // same moment each joined the manifest they read, and the later write dropped the other space
    // (coherence review 2026-12-13, C5).
    for (let attempt = 0; attempt < CAS_ATTEMPTS; attempt++) {
        const man = await readWorkspaceMetaRecord(storage, orgId, ws, 'meta.manifest', config.nodeId);
        const value = man?.value && typeof man.value === 'object' && !Array.isArray(man.value) ? man.value as Record<string, unknown> : null;
        if (!man || !value || !Array.isArray(value.objectTypes)) {
            return refusal(409, 'NO_STRUCTURE', 'This workspace has no structure yet, so there is nothing to add a space to. Its creator sets it up first.');
        }
        let union: ReturnType<typeof unionObjectTypes>;
        try {
            union = unionObjectTypes(value, request.spaces, stamp);
        } catch (e) {
            if (e instanceof WorkspaceMetaError) return refusal(400, 'INVALID_SPACE', e.message);
            throw e;
        }
        if (!union.added.length) return { added: [], skipped: union.skipped };
        const nested = nestedSchemaRefusal(value.objectTypes as Array<Record<string, unknown>>, union, request);
        if (nested) return nested;
        const manifestValue: Record<string, unknown> = { ...value, objectTypes: union.objectTypes, id: orgId, status: (value.status as string) || 'active' };
        // Before the schema locks and the write below, so a refused change writes nothing.
        const changed = fenceChangeRefusal(value, manifestValue, { principal: caller.principal, roles: caller.roles, scopes: caller.scopes });
        if (changed) return refusal(changed.status, changed.code, changed.message, changed.details);
        const crowded = await activeSpacesRefusal(storage, config, root, value, manifestValue);
        if (crowded) return refusal(crowded.status, crowded.code, `${crowded.message} Nothing was changed.`, { ...crowded.details });
        const valid = await validateMemoryWrite(`${root}.meta.manifest`, manifestValue, storage);
        if (!valid.valid) return refusal(422, 'INVALID_SPACE', 'The workspace structure would not be valid with this space: ' + JSON.stringify(valid.errors), { violations: valid.errors });
        // The namespaces this change adds and sent a schema for, and whether the organism has room for the
        // locks: before the approval below, which the first ask uses up.
        const schemas = Object.fromEntries(addedSpacesOf(value.objectTypes as unknown[], union)
            .map(o => String(o.namespace)).filter(ns => request.schemas[ns]).map(ns => [ns, request.schemas[ns]!]));
        const full = await organismLockRefusal(storage, lockRoom(config), orgId, Object.entries(schemas)
            .map(([ns, schemaJson]) => ({ row: lockRowKey({ keyPattern: `${root}.${ns}`, applyTo: 'prefix' }), bytes: lockBytes({ schemaJson }) })));
        if (full) return refusal(full.status, full.code, `${full.message} Nothing was changed.`, { ...full.details });
        // Where the rule on structure changes is on, an agent's space waits here as it does on
        // updateWorkspaceMeta. Compared without the stamp, whose time differs in every call, and asked
        // once: the approval is used up by the first ask, and a later attempt adds the same spaces.
        if (attempt === 0) {
            const asked = { ...value, objectTypes: unionObjectTypes(value, request.spaces).objectTypes };
            const held = await agentPolicyChangeHold({ storage, config }, { principal: caller.principal, roles: caller.roles },
                { orgId, wsId: ws }, value, asked, `${root}.meta.manifest`, Object.keys(request.schemas).length ? request.schemas : undefined);
            if (held) return refusal(held.status, held.code, held.message, held.details);
        }
        if (!await writtenOnVersion(() => writeWorkspaceMetaRecord(storage, `${root}.meta.manifest`, man.ownerGaii, manifestValue, man, man.version))) continue;
        // The schema locks come after the manifest write has landed, and only for the namespaces that
        // write added: the entries the union took, not every request entry that shares a name with one
        // (security audit 2026-12-13, F-507363d759 and F-0603899583). Locked before the write, a change
        // that lost every attempt, or whose space another change added first, left a lock in the
        // creator's name on a namespace it never added; matched by name, a request that repeated a
        // space's name carried an existing namespace through and locked a space other members write.
        // The holder is the one the workspace has at the write, not the one the caller read: the creator's
        // account can be erased meanwhile, and the organism holds the workspace then. A workspace removed
        // meanwhile gets no lock.
        if (Object.keys(schemas).length) {
            const out = await storeSpaceLocks({ storage, config }, { orgId, ws }, schemas,
                reg => workspaceHolder(reg.record.ownerGaii, reg.creator, config.nodeId), { onlyNew: true });
            // Another change took the last room since the question above: the spaces are there, without a lock.
            if (!out.stored && out.full) {
                return refusal(out.full.status, out.full.code,
                    `${out.full.message} The spaces were added without their structure locks: ${union.added.join(', ')}.`, { ...out.full.details });
            }
        }
        return { added: union.added, skipped: union.skipped };
    }
    return raced('structure');
}

/** Run a versioned meta write: true when it landed, false when another write came first. */
async function writtenOnVersion(write: () => Promise<void>): Promise<boolean> {
    try {
        await write();
        return true;
    } catch (e) {
        if (e instanceof WorkspaceMetaError && e.code === 'VERSION_CONFLICT') return false;
        throw e;
    }
}

/** The refusal when other changes overtook every attempt; nothing of this change was written. */
function raced(what: string): ChangeRefusal {
    return refusal(409, 'VERSION_CONFLICT', `The workspace's ${what} was changed by others every time this change tried to save it. Nothing was changed; send it again.`);
}

/** A document space of the workspace, by its name or its namespace, from the manifest that counts. */
export async function resolveDocumentSpace(
    deps: ChangeDeps, orgId: string, ws: string, space: string,
): Promise<{ name: string; namespace: string } | ChangeRefusal> {
    const man = await readWorkspaceMetaRecord(deps.storage, orgId, ws, 'meta.manifest', deps.config.nodeId);
    const types = ((man?.value as { objectTypes?: Array<Record<string, unknown>> } | undefined)?.objectTypes ?? []);
    const ot = types.find(o => (o?.name === space || o?.namespace === space) && typeof o.namespace === 'string' && isMemoryBackedSpace(o));
    const isDoc = !!ot && (ot.mode === 'document' || (!ot.mode && ot.kind === 'document'));
    if (!ot || !isDoc) {
        const docs = types.filter(o => o?.mode === 'document' || (!o?.mode && o?.kind === 'document')).map(o => String(o.name));
        return refusal(422, 'NOT_A_DOCUMENT_SPACE',
            `Sections belong to a document space, and "${space}" is not one in this workspace. Its document spaces: ${docs.length ? docs.join(', ') : 'none yet'}.`);
    }
    return { name: String(ot.name), namespace: String(ot.namespace) };
}

/** One document space's section index: the record that counts, and the index it holds. */
export async function readSections(
    deps: ChangeDeps, orgId: string, ws: string, spaceName: string,
): Promise<{ record: MemoryRecord | null; sections: Section[] }> {
    const record = await readWorkspaceMetaRecord(deps.storage, orgId, ws, `meta.sections.${spaceName}`, deps.config.nodeId);
    return { record, sections: readStoredSections(record?.value) };
}

/**
 * Write a section index into the record that counts, or, when there is none yet, under `registrar`:
 * the identity that registered the workspace. `stamp` records who changed it, when, and who approved it.
 *
 * `next` makes the index to write from the index as it is read here, and the record is written on
 * that version; when another change lands between the read and the write, `next` runs again on the
 * index as it is then. Two documents filed at the same moment each wrote the index they had read, and
 * the later write dropped the other one (coherence review 2026-12-13, C5). Answers the index written.
 *
 * The former places of deleted documents (sections.ts FormerPlace) ride along in the same record: every
 * write keeps those still within the bin's grace window, and `places`, when given, changes them from
 * the places and the index as read, on the same version as the index.
 */
export async function writeSections(
    deps: ChangeDeps,
    args: {
        orgId: string; ws: string; spaceName: string; registrar: string; stamp: Record<string, unknown>;
        next: (current: Section[], places: FormerPlaces) => Section[];
        places?: (current: FormerPlaces, sections: Section[]) => FormerPlaces;
    },
): Promise<Section[] | ChangeRefusal> {
    const { orgId, ws, spaceName, registrar, stamp } = args;
    const key = `${wsRoot(orgId, ws)}.meta.sections.${spaceName}`;
    for (let attempt = 0; attempt < CAS_ATTEMPTS; attempt++) {
        const { record, sections } = await readSections(deps, orgId, ws, spaceName);
        const kept = keepFormerPlaces(readFormerPlaces(record?.value), deps.config.memoryDeleteGraceDays, nowOf(deps).getTime());
        const next = args.next(sections, kept);
        const places = args.places ? args.places(kept, sections) : kept;
        const value = { sections: next, ...(Object.keys(places).length ? { formerPlaces: places } : {}), ...stamp };
        if (await writtenOnVersion(() => writeWorkspaceMetaRecord(deps.storage, key, record?.ownerGaii ?? registrar, value, record, record?.version ?? 0))) {
            return next;
        }
    }
    return raced('section index');
}

/**
 * Which of `ids` still name a record in the space: a bare key, a draft, a published copy or a
 * version, under anyone. One key-only scan of the space, so no value is loaded. With `history`
 * false a `.version.N` row does not count: the workspace shows a document by its published copy, its
 * draft or its bare key, so one left with history rows alone is gone from the page.
 */
export async function existingDocIds(
    deps: ChangeDeps, orgId: string, ws: string, namespace: string, ids: string[], history = true,
): Promise<Set<string>> {
    const prefix = `${wsRoot(orgId, ws)}.${namespace}.`;
    const keys = (await deps.storage.listMemoryKeysByPrefix(prefix)).map(r => r.key);
    // The id is read from the end of the key (recordRowAt), so a page whose id holds a dot is found
    // under its whole id; split on the first dot it read as gone (secaudit2026oct31w2 round 10b). A
    // bare rest with a dot in it is taken whole, as such a page's id.
    const rows = keys.map(k => { const rest = k.slice(prefix.length); return { id: recordRowAt(rest)?.id ?? rest, version: recordRowAt(rest)?.copy === 'version' }; });
    const present = new Set(rows.filter(r => history || !r.version).map(r => r.id));
    return new Set(ids.filter(id => present.has(id)));
}
