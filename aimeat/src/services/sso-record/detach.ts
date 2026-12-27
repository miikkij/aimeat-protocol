/**
 * @file detach.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Takes a sign-in connection off an organism, with the refusal it can answer.
 * @structure SsoAdminRefusal · refuse · lockedRefusal · detachConnectionFromOrganism
 * @usage import { SsoAdminRefusal } from '../sso-record/detach.js';
 * @version-history
 *   v1.0.0 — 2026-12-27 — Moved from sso/connections.ts unchanged (folder boundaries, phase 4).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { emitChange } from '../event-bus.js';
import { logger } from '../../utils/logger.js';

export interface SsoAdminRefusal { ok: false; status: number; code: string; message: string }

export const refuse = (status: number, code: string, message: string): SsoAdminRefusal => ({ ok: false, status, code, message });

/** The connections_locked freeze, read per call so sealing takes effect without a restart. */
export function lockedRefusal(config: AimeatConfig): SsoAdminRefusal | null {
  return config.ssoConnectionsLocked
    ? refuse(403, 'SEALED_CONFIG', 'SSO connection management is locked on this node (sso.connections_locked)')
    : null;
}

/**
 * The organism's side of a binding: an owner of the organism removes a connection from their own
 * organism (PATCH /v1/organisms/:id/groups `detach_connection`, services/organism-groups/groups.ts, which
 * checks the caller owns the organism). The people the connection already added stay members; it
 * adds nobody more. Refused while connection management is locked on this node.
 */
export async function detachConnectionFromOrganism(
  config: AimeatConfig, storage: Storage, organismId: string, connectionId: string, by: string,
): Promise<SsoAdminRefusal | { ok: true; connection: { id: string; name: string } }> {
  const locked = lockedRefusal(config);
  if (locked) return locked;
  const conn = await storage.getSsoConnection(connectionId);
  const notBound = () => refuse(404, 'NOT_FOUND', `No organisation sign-in "${connectionId}" is connected to this organism.`);
  if (!conn || conn.organismId !== organismId) return notBound();
  // Conditional write: an operator who moved the connection to another organism after the read above
  // keeps that binding, and this detach answers as for a connection not bound here.
  if (!await storage.clearSsoConnectionOrganismIf(connectionId, organismId)) return notBound();
  logger.warn('[sso-organism-binding] an organism owner removed a connection from their organism', { connection: connectionId, organism: organismId, by });
  emitChange('config');
  return { ok: true, connection: { id: conn.id, name: conn.name } };
}
