/**
 * @file src/services/publish-requests/records.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where a publish request is stored: `publish.requests.<id>` in the service namespace of
 *   the account it is asked on (services/service-records.ts), which no memory route writes.
 *
 *   WHY NOT THE ACCOUNT'S OWN MEMORY. The decision reads everything it acts on out of this record:
 *   who answers (the owner, or the node's operators), whether it takes the owner in person, what is
 *   approved and the digest of its content. Until 2026-12-22 the record was in the owner's own
 *   namespace under a reserved prefix, which refuses an app and an agent and not the owner in person.
 *   So the owner could name themselves the approver of a question the operators answer, change what the
 *   operators were about to approve, or write a whole request of such a kind (security review portion
 *   31, LEAD-publish-request-record).
 *
 *   The account reads its requests at GET /v1/publish-requests and with aimeat_publish_requests, as
 *   before. Its data export carries them and its erasure removes them, as every service record.
 *
 *   A leaf module: store.ts and public-update-content.ts both read through it.
 * @structure PUBLISH_REQUEST_PREFIX · readRequestRecord · listRequestRecords · writeRequestRecord ·
 *   renameAppInRequestRecords · movePublishRequestsOnce
 * @usage
 *   const value = await readRequestRecord(storage, ownerGhii, id);
 *   await writeRequestRecord(storage, ownerGhii, request.id, request);
 * @version-history
 *   v1.2.0 — 2026-12-26 — renameAppInRequestRecords: the requests of an app that moves with its grants stay
 *     its own (security review portion 76).
 *   v1.1.1 — 2026-12-22 — A visitor from a node whose id is one word has its requests where no principal
 *     writes, as every other account (security review portion 31).
 *   v1.1.0 — 2026-12-22 — A request the account writes while the move's claim stands is no request, and
 *     a question changed by hand is closed in the moved copy, not after the step; the one-word node's
 *     fallback is serviceRecords' own (security review portion 31).
 *   v1.0.0 — 2026-12-22 — Initial: the records move out of the accounts' own memory.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { currentNodeId, localAccountOf } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { moveServicePrefixOnce, serviceRecords, type FromOwnNamespace, type ServiceRecords } from '../service-records.js';
import { updateMemoryRecord, UNCHANGED } from '../record-cas.js';
import { equalAppId } from '../../utils/app-name-match.js';

/** What every request record's key starts with; the rest is the request id. */
export const PUBLISH_REQUEST_PREFIX = 'publish.requests.';
/** A request record lives this long from its creation, so the one who asked can read the outcome. */
const RECORD_HOURS = 30 * 24;

/** The kinds only the node's operators answer (extension/code-hold.ts, extension/email-policy-ask.ts). */
const OPERATOR_KINDS: ReadonlySet<string> = new Set(['extension-code', 'extension-email-policy']);

/**
 * A request found in the account's own memory, where it was until 2026-12-22. One the account wrote
 * after this node first tried the move is no request. A waiting question of a kind only the operators
 * answer that names another approver was changed by hand: it counts as closed, so nobody answers it,
 * and the one who wants it asks again.
 */
const fromAccountMemory: FromOwnNamespace = (value, row) => {
  if (row.late) return null;
  const v = value as { kind?: unknown; state?: unknown; approval?: { approver?: unknown } } | null;
  if (!v || v.state !== 'awaiting_owner' || !OPERATOR_KINDS.has(String(v.kind)) || v.approval?.approver === 'operators') return value;
  // The row's own time, not now: the move compares its copy with the same value at a later start.
  return { ...v, state: 'outdated', decided_at: row.updatedAt, outcome: { reason: 'the operators answer this question, and its record named another approver' } };
};

/**
 * The account's request records. On a node whose id is one word its own accounts' stay in the account's
 * own namespace. Until movePublishRequestsOnce has run, a request is read where it was; only for this
 * node's own accounts, because the step's record is this node's.
 */
function recordsOf(storage: Storage, ownerGhii: string): ServiceRecords<unknown> {
  return serviceRecords<unknown>(storage, PUBLISH_REQUEST_PREFIX, {
    legacyOwnerNamespace: localAccountOf(ownerGhii) !== null, fromOwnNamespace: fromAccountMemory, ownNamespaceWithoutServiceOne: currentNodeId(),
  });
}

/** One stored request as it stands, or null. */
export async function readRequestRecord(storage: Storage, ownerGhii: string, id: string): Promise<unknown> {
  return recordsOf(storage, ownerGhii).get(ownerGhii, id);
}

/** Every stored request of the account. */
export async function listRequestRecords(storage: Storage, ownerGhii: string): Promise<unknown[]> {
  return (await recordsOf(storage, ownerGhii).list(ownerGhii)).map(r => r.value);
}

/** Store a request. Its lifetime counts from its first write. */
export async function writeRequestRecord(storage: Storage, ownerGhii: string, id: string, value: unknown): Promise<void> {
  await recordsOf(storage, ownerGhii).put(ownerGhii, id, value, { ttlHours: RECORD_HOURS });
}

/**
 * An app moved to another owner with the grants people gave it: the requests it filed, in every
 * account, name it by its new reference, so it reads them and its next change joins the waiting one
 * (services/app-rename/kept-permissions.ts). `requested_by.principal` holds no owner and stays.
 */
export async function renameAppInRequestRecords(storage: Storage, fromRef: string, toRef: string): Promise<void> {
  const filename = fromRef.slice(fromRef.indexOf('/') + 1);
  for (const { ownerGaii, key } of await storage.listAllMemoryByKeyShape(PUBLISH_REQUEST_PREFIX, '', { valueContains: filename, includeArchived: true })) {
    await updateMemoryRecord(storage, ownerGaii, key, rec => {
      const v = rec?.value as { requested_by?: { app?: unknown } } | null | undefined;
      return typeof v?.requested_by?.app === 'string' && equalAppId(v.requested_by.app, fromRef)
        ? { value: { ...v, requested_by: { ...v.requested_by, app: toRef } } } : UNCHANGED;
    });
  }
}

/**
 * Move the requests from the accounts' own memory into their service namespaces, once per node
 * (server-bootstrap/once-only-keep-steps.ts), so a request that waits today is still answered. Each
 * row moves as fromAccountMemory reads it, so a question changed by hand is closed in the copy itself
 * and never stands open in the service namespace, wherever the step stops.
 */
export async function movePublishRequestsOnce(
  storage: Storage, config: Pick<AimeatConfig, 'nodeId'>,
): Promise<{ ran: boolean; moved: number; kept: number }> {
  return moveServicePrefixOnce(storage, config, PUBLISH_REQUEST_PREFIX, {
    fromOwnNamespace: (value, row) => {
      const out = fromAccountMemory(value, row);
      if (out !== null && out !== value) {
        logger.warn('Publish request: a question for the operators named another approver and was closed', {
          event: 'publish.request_approver_changed', id: (value as { id?: unknown }).id, kind: (value as { kind?: unknown }).kind,
        });
      }
      return out;
    },
  });
}
