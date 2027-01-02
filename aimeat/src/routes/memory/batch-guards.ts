/**
 * @file batch-guards.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Identical entry guards used by the memory batch routes (bulk, import) and the copy.
 * @structure batchKeyRefusal; factsWriterOf; storageReferenceRefusal; visibilityRefusal; organismWriteRefusalFor;
 *   routePublishAsk; batchCapRefusalFor; batchWriteAsks; fileBatchWriteAsks; batchPublishAnswer
 * @version-history
 *   2027-01-02 — A bulk entry takes visibility `workspace` with its workspaces: workspaceEntryRefusal
 *     (Core DATA-06).
 *   2026-12-26 — factsWriterOf: who writes, for the rule of a company's public facts (services/company/company-facts-key.ts).
 *   2026-12-26 — An import with content_only still brings the list of the records a package brought, which
 *     is reserved now (security review portion 72).
 *   2026-12-26 — batchWriteAsks: an entry that turns a team's approval gate off, by anything but a person in
 *     person, waits for a lead (services/team-record/gate-hold.ts; security review portion 80).
 *   2026-12-24 — batchKeyRefusal moved to services/memory/key-refusal.ts, unchanged, and is exported from
 *     here still: the records of a home move ask it too (security review portion 53).
 *   2026-12-03 — organismWriteRefusalFor asks the organism's and the workspace's agent policy
 *     (services/place/agent-policy.ts).
 *   2026-10-27 — batchWriteAsks and fileBatchWriteAsks: an entry of the welcome page's switch asks the
 *     publish gate as PUT /v1/portfolio/config does, and an entry that changes where a mail refinery
 *     reads and files mail, by a writer that may not run it, asks the owner (services/memory-write-asks.ts;
 *     secaudit2026oct26).
 *   2026-10-18 — batchCapRefusalFor: an entry of POST /v1/memory/bulk or POST /v1/memory/import that
 *     would raise its record past its label's audience cap fails with LABEL_CAPS_AUDIENCE before the
 *     batch stores anything (plan doc-mvdipuyqraas, L3.2).
 *   2026-10-18 — routePublishAsk and batchPublishAnswer: POST /v1/memory/bulk, POST /v1/memory/import
 *     and POST /v1/memory/copy ask the publish gate the single write asks (publishAskOf with the
 *     request's callerOf; plan doc-mvcn6c7e4e5q, V4). organismWriteRefusalFor moved here from bulk.ts,
 *     because the copy route moved to copy.ts, and reads the caller from callerOf(req).
 *   2026-10-17 — visibilityRefusal names 'organism:<organism id>' among the words a write takes; the
 *     membership refusal itself is the shared writer's (services/organism-visibility.ts).
 *   2026-10-16 — visibilityRefusal: an entry of the bulk write takes the visibilities the single write takes, read from MemoryWriteSchema (QA audit list review).
 *   1.1.0 2026-10-11 An `agents.` key that carries an identity where the name belongs is refused.
 *   1.0.0 2026-09-27 Extract the shared rules and apply file-reference checks on restore.
 */
import type { Request } from 'express';
import type { Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { isPackageListKey, isReservedServerKey } from '../../utils/reserved-keys.js';
import { checkOrganismNamespaceAccess } from '../../services/place/namespace-access.js';
import { teamRecordWriteGate } from '../../services/team-record/gate-hold.js';
import type { ManifestWrite } from '../../services/place/fenced-space.js';
import type { BatchPublishRequest } from '../../services/memory/batch-write.js';
import { publishAskOf, type PublishAsk } from '../../services/publish-requests/ask.js';
import { callerOf } from '../../middleware/caller.js';
import { batchKeyRefusal } from '../../services/memory/key-refusal.js';
import { isSecretRecordKey } from '../../services/secret/records.js';
import type { CompanyFactsWriter } from '../../services/company/company-facts-key.js';
import { resolveIdentity } from '../../utils/gaii.js';
import { MemoryWriteSchema } from '../../models/schemas.js';
import { MEMORY_WRITE_VISIBILITIES } from '../../utils/visibility-words.js';
import { memoryWorkspaceRefusal, workspaceWithoutLevelRefusal } from '../../storage/memory-sharing.js';
import { normalizeWorkspaceRefs } from '../../utils/workspace-ref.js';
import { memoryCapRefusal } from '../../services/memory-gate/publish-gate.js';
import { memoryTarget } from '../../services/classification/label-rows.js';
import { audienceOfVisibility } from '../../services/classification/audience-cap.js';
import { memoryWriteAsks, fileMemoryWriteAsks, type MemoryWriteAsk } from '../../services/memory/write-asks.js';

// The key rule is a service, so that a home move asks the same one (services/memory/key-refusal.ts).
export { batchKeyRefusal };

/** The caller of this request, as the rule of a company's public facts reads a writer. */
export function factsWriterOf(req: Request, nodeId: string): CompanyFactsWriter {
  const auth = req.auth!;
  return { principal: resolveIdentity(auth, nodeId), roles: auth.roles, scopes: auth.scopes ?? [], federated: auth.federated, app: auth.app };
}

/**
 * A record the server acts on or makes itself: a setting, a waiting job, a publish request, a
 * notification, a sealed secret. An import with `content_only` leaves it out: a copy of an account
 * brought to another server must not start old work or put another server's settings in force there.
 * The list of the records a package brought comes with those records: it starts and sets nothing.
 */
export const isServerActsOnKey = (key: string): boolean => (isReservedServerKey(key) && !isPackageListKey(key)) || isSecretRecordKey(key);

export async function storageReferenceRefusal(storage: Storage, gaii: string, value: unknown): Promise<string | null> {
  if (!value || typeof value !== 'object' || !('_type' in value) || value._type !== 'storage_ref') return null;
  if (!('storage_key' in value) || typeof value.storage_key !== 'string' || !value.storage_key) {
    return 'storage_ref requires a valid storage_key string';
  }
  if (!(await storage.getStorageFile(gaii, value.storage_key))) return `referenced storage file not found: ${value.storage_key}`;
  return null;
}

/**
 * The visibility of one bulk entry, held to the rule of the single write (POST /v1/memory and
 * aimeat_memory_write both read MemoryWriteSchema): absent means private, and a value the single
 * write refuses is refused here too. An entry at `workspace` names its workspaces (workspaceEntryRefusal).
 */
export function visibilityRefusal(visibility: unknown): string | null {
  if (MemoryWriteSchema.shape.visibility.safeParse(visibility).success) return null;
  const allowed = [...MEMORY_WRITE_VISIBILITIES, 'workspace (with workspace_refs)', 'organism:<organism id>'].join(', ');
  return `visibility "${String(visibility)}" is not one a memory write takes. Use one of ${allowed}, or leave it out for private.`;
}

/**
 * Why a bulk entry cannot be stored at `workspace`, or null: an address of the wrong form, or no address
 * for a record that is not at that level already. The record is read only for an entry that names none.
 */
export async function workspaceEntryRefusal(
  storage: Storage, gaii: string, key: string, entry: { visibility?: unknown; workspace_ref?: unknown; workspace_refs?: unknown },
): Promise<string | null> {
  if (entry.visibility !== 'workspace') {
    const misplaced = workspaceWithoutLevelRefusal(entry.visibility, normalizeWorkspaceRefs(entry.workspace_refs, entry.workspace_ref));
    return misplaced ? `${misplaced.code}: ${misplaced.message}` : null;
  }
  const shape = MemoryWriteSchema.pick({ workspace_ref: true, workspace_refs: true }).safeParse(entry);
  if (!shape.success) return `INVALID_INPUT: ${shape.error.issues.map(i => `${i.path.join('.')} ${i.message}`).join('; ')}`;
  if (normalizeWorkspaceRefs(entry.workspace_refs, entry.workspace_ref)) return null;
  const refused = memoryWorkspaceRefusal('workspace', undefined, await storage.getMemoryMeta(gaii, key));
  return refused
    ? `${refused.code}: ${refused.message} The levels that need no workspace: ${MEMORY_WRITE_VISIBILITIES.join(', ')}.` : null;
}

/**
 * The organism rule (services/place/namespace-access.ts) for a key a batch route or the copy writes
 * under `principal`, the identity the record lands under, as services/memory/write.ts asks it for
 * POST /v1/memory and the MCP write. Null for a key outside `organism.`.
 *
 * The session's scopes and `write` ride along for the fenced-space rule (services/place/fenced-space.ts):
 * a session that covers organism:direct writes a record space that names extensions directly, and
 * a write to a workspace's manifest record is compared by value when the caller of this helper
 * hands the value over, and read as the removal of every fence when it does not.
 */
export function organismWriteRefusalFor(ctx: { storage: Storage; config: AimeatConfig }) {
  return (req: Request, principal: string, key: string, write?: ManifestWrite) => {
    // The request's caller object (middleware/caller.ts): its account, roles and scopes.
    const caller = callerOf(req, ctx.config.nodeId, ctx.storage);
    return checkOrganismNamespaceAccess({ storage: ctx.storage, config: ctx.config }, {
      principal, owner: caller.owner, roles: [...caller.roles], scopes: [...caller.scopes],
    }, key, 'write', write, { act: 'auto' });
  };
}

/**
 * The publish gate for a memory route (services/publish-requests/ask.ts publishAskOf, the gate
 * POST /v1/memory asks through services/memory-gate/publish-gate.ts): allowed, refused (nobody on this node
 * to ask), or ask the owner. Asked once per request; whether a given entry RAISES its record to public
 * is decided where the stored level is known.
 */
export function routePublishAsk(ctx: { storage: Storage; config: AimeatConfig }, req: Request): PublishAsk {
  return publishAskOf(ctx, callerOf(req, ctx.config.nodeId, ctx.storage), req.auth?.app);
}

/**
 * The label's audience cap for one entry of a batch route (plan doc-mvdipuyqraas, L3.2), as the single
 * write asks it: the failure reason for an entry that would raise its record past its label's cap
 * (`LABEL_CAPS_AUDIENCE: …`), or null. Asked before the batch stores anything; an entry at private
 * reads nothing.
 */
export function batchCapRefusalFor(ctx: { storage: Storage; config: AimeatConfig }, req: Request, where: string) {
  const caller = callerOf(req, ctx.config.nodeId, ctx.storage);
  return async (gaii: string, key: string, visibility: unknown): Promise<string | null> => {
    if (audienceOfVisibility(visibility) === 'private') return null;
    const before = await ctx.storage.getMemory(gaii, key);
    const refused = await memoryCapRefusal(ctx, caller, [memoryTarget(gaii, key)], visibility, before?.visibility, where);
    return refused ? `${refused.code}: ${refused.message}` : null;
  };
}

/**
 * What a batch route adds to its answer for the publish gate: the requests per entry (and 202 when any
 * was filed), and a warning per entry whose request could not be filed.
 */
/** A batch entry's questions held back for the owner (services/memory/write-asks.ts). */
export type BatchWriteAsks = { key: string; asks: MemoryWriteAsk[] };

/**
 * The owner's other questions for one batch entry, as the single write asks them: the refusal the
 * entry fails with, or the value to store (all but the changes asked about: the welcome page's switch,
 * a mail refinery's destination) and the questions to file after the batch (secaudit2026oct26).
 * `entry` is what an import adds: its lifetime, and whether the batch skips a key that exists, so that an
 * entry which writes nothing asks a team's leads nothing.
 */
export async function batchWriteAsks(
  deps: { storage: Storage; config: AimeatConfig }, req: Request, gaii: string, key: string, value: unknown,
  entry: { ttlHours?: unknown; skipsExisting?: boolean } = {},
): Promise<{ refusal: string } | { value: unknown; ask: BatchWriteAsks | null }> {
  const who = callerOf(req, deps.config.nodeId, deps.storage);
  const gateOff = await teamRecordWriteGate(deps, { principal: who.principal, roles: req.auth!.app ? [...who.roles, 'app'] : who.roles },
    { target: gaii, key, value, ttlHours: typeof entry.ttlHours === 'number' ? entry.ttlHours : null, skipsExisting: entry.skipsExisting });
  if (gateOff) return { refusal: `${gateOff.code}: ${gateOff.message}` };
  const asked = await memoryWriteAsks(deps, {
    principal: who.principal, targetGaii: gaii, roles: who.roles, scopes: who.scopes, federated: who.visitor,
    ...(req.auth!.app ? { app: req.auth!.app } : {}),
  }, key, value);
  if ('refused' in asked) return { refusal: `${asked.refused.code}: ${asked.refused.message}` };
  return asked.asks.length ? { value: asked.value, ask: { key, asks: asked.asks } } : { value, ask: null };
}

/** File a batch's questions for the entries that landed, into the batch's answer. */
export async function fileBatchWriteAsks(
  deps: { storage: Storage; config: AimeatConfig }, asks: readonly BatchWriteAsks[],
  written: { items: Array<{ key: string; status: string }>; publishRequests: BatchPublishRequest[]; warnings: Array<{ key: string; code: string; message: string }> },
): Promise<void> {
  const landed = new Set(written.items.filter(r => r.status === 'created' || r.status === 'updated').map(r => r.key));
  for (const entry of asks) {
    if (!landed.has(entry.key)) continue;
    const filed = await fileMemoryWriteAsks(deps, entry.asks);
    if (filed.publishRequest) written.publishRequests.push({ key: entry.key, ...filed.publishRequest });
    written.warnings.push(...filed.warnings.map(w => ({ key: entry.key, ...w })));
  }
}

export function batchPublishAnswer(written: { publishRequests: BatchPublishRequest[]; warnings: Array<{ key: string; code: string; message: string }> }): {
  status: 200 | 202; fields: { publish_requests?: BatchPublishRequest[]; warnings?: Array<{ key: string; code: string; message: string }> };
} {
  return {
    status: written.publishRequests.length > 0 ? 202 : 200,
    fields: {
      ...(written.publishRequests.length ? { publish_requests: written.publishRequests } : {}),
      ...(written.warnings.length ? { warnings: written.warnings } : {}),
    },
  };
}
