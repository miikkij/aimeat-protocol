/**
 * @file src/services/security/pseudonym-key.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The server's pseudonym key: 32 random bytes in the record `compliance.pseudonym-key` of
 *   system@<node>, made on first use. Whatever turns a name or a value into an id that does not say whose
 *   it is hashes it under this key: the stand-ins of protect mode (classification/internal/pseudonymise.ts), a kept
 *   account name, the notice that counts an account's refused uploads. It never leaves this server.
 *
 *   A LEAF. It imports no service folder, because security-incident.ts needs the key and the
 *   classification family's own files report through security-incident.ts (check:family-index).
 * @structure pseudonymKey(storage, nodeId) · resetPseudonymKey()
 * @usage const key = await pseudonymKey(storage, config.nodeId);
 * @version-history
 *   v1.0.0 — 2026-12-27 — Moved out of classification/internal/pseudonymise.ts, unchanged.
 */
import { randomBytes } from 'node:crypto';
import type { Storage } from '../../storage/interface.js';
import { updateRecord, UNCHANGED } from '../record-cas.js';

const KEY = 'compliance.pseudonym-key';

// process-local: the server's pseudonym key, read once from its record; every process reads the same record.
let cached: { nodeId: string; key: Buffer } | null = null;

/** The server's pseudonym key, made on first use. It never leaves this server. */
export async function pseudonymKey(storage: Storage, nodeId: string): Promise<Buffer> {
  if (cached?.nodeId === nodeId) return cached.key;
  const parse = (v: unknown) => (typeof v === 'object' && v && typeof (v as { key?: unknown }).key === 'string' ? (v as { key: string }) : null);
  const system = `system@${nodeId}`;
  const stored = parse((await storage.getMemory(system, KEY))?.value);
  const hex = stored?.key ?? (await updateRecord(storage, system, KEY, parse,
    cur => (cur ? UNCHANGED : { key: randomBytes(32).toString('hex') }), { tag: 'compliance', ttlHours: null }))!.key;
  cached = { nodeId, key: Buffer.from(hex, 'hex') };
  return cached.key;
}

/** Test seam: forget the cached key. */
export function resetPseudonymKey(): void {
  cached = null;
}
