/**
 * @file audit.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The audit line that a data access writes, in one function for every reader that asks
 *     consent.
 * @structure auditDataAccess
 * @usage import { auditDataAccess } from '../consent-audit/audit.js';
 * @version-history
 *   v1.0.0 — 2026-12-27 — Moved from consent/consent.ts unchanged (folder boundaries, phase 4).
 */
import { v4 as uuidv4 } from 'uuid';
import type { Storage, ConsentAuditEntry } from '../../storage/interface.js';
import { bufferConsentAudit } from './audit-buffer.js';

/**
 * Record an audit entry for data access or a consent mutation. Enqueues into the in-memory
 * consent-audit buffer (flushed in batches off the request path) rather than writing to
 * storage synchronously. The `storage` param is kept for signature stability but unused.
 *
 * Policy (see consent-audit-buffer.ts): callers only audit what is worth keeping — access
 * DENIALS (allowed:false) and consent MUTATIONS (grant/revoke). Allowed reads are no longer
 * audited; that was the bulk of the unbounded growth and the per-read write that slowed reads. One
 * allowed read is: what an extension reads on the person's permission (extension/internal/person-data.ts).
 */
export async function auditDataAccess(
  _storage: Storage,
  consentId: string | null,
  ownerGaii: string,
  accessorGaii: string,
  memoryKey: string,
  action: ConsentAuditEntry['action'],
  allowed: boolean,
): Promise<void> {
  bufferConsentAudit({
    id: uuidv4(),
    consentId: consentId ?? 'none',
    ownerGaii,
    accessorGaii,
    memoryKey,
    action,
    timestamp: new Date().toISOString(),
    allowed,
  });
}
