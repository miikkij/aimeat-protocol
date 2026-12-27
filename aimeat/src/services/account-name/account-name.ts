/**
 * @file src/services/account-name/account-name.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which name a NEW account may have. Two questions, asked by every route and service that
 *   creates an account: is the name allowed (accountNameRefusal), and is it free (accountNameTaken).
 *   Without AIMEAT_PROTECT_ACCOUNT_NAMES (registration.protect_names) they are the owner-name rule and
 *   the owner table, as before. With it:
 *
 *   - A name that looks like this service is refused: a stranger called `support-team` would be taken
 *     for the people who run the node.
 *   - The name of an account deleted while the setting was on stays taken. The public addresses, the
 *     mentions and the conversations of the old holder name `name@node`, and a new holder would get them.
 *     The answer is the one a name in use gets, so nobody learns that an account was deleted.
 *
 *   WHAT IS KEPT OF A DELETED ACCOUNT. A keyed hash of the name (HMAC-SHA-256 with the node's pseudonym
 *   key, which never leaves the node), and nothing that says whose it was or when it went. The hashes are
 *   in 16 records under system@<node>, by their first digit, so a node with hundreds of thousands of
 *   deleted accounts still writes one small record per deletion.
 *
 *   The first operator's account is not asked (routes/setup.ts, routes/admin/setup-register.ts): the
 *   person who sets the node up is the service.
 * @structure accountNameRefusal(config, name) · accountNameTaken(storage, config, name) ·
 *   accountNameRetired(storage, config, name) · retireAccountName(storage, config, name)
 * @usage
 *   const refusal = accountNameRefusal(config, name);          // a sentence, or null
 *   if (await accountNameTaken(storage, config, name)) …       // NAME_TAKEN
 * @version-history
 *   v1.1.0 — 2026-12-27 — accountNameRetired(): the operator's program asks whether an account is deleted
 *     already (consumer accounts phase 7).
 *   v1.0.1 — 2026-12-27 — The digits at the end of a word are cut in one pass (code scanning #1976).
 *   v1.0.0 — 2026-12-26 — Initial (consumer accounts phase 4).
 */
import { createHmac } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { validateOwnerName } from '../../utils/gaii.js';
import { updateRecord, UNCHANGED } from '../record-cas.js';
import { pseudonymKey } from '../security/pseudonym-key.js';

/** A part of a name, between hyphens, that reads as the service itself. The reserved names stay reserved everywhere. */
const SERVICE_WORDS = new Set([
  'admin', 'admins', 'administrator', 'operator', 'operators', 'support', 'help', 'helpdesk', 'service', 'services',
  'customerservice', 'security', 'billing', 'payment', 'payments', 'invoice', 'invoices', 'official', 'moderator', 'moderators',
  'moderation', 'staff', 'system', 'root', 'abuse', 'postmaster', 'webmaster', 'hostmaster', 'noreply',
  'tuki', 'asiakaspalvelu', 'yllapito', 'laskutus', 'tietoturva', 'virallinen',
  'soporte', 'ayuda', 'seguridad', 'facturacion', 'oficial',
]);

/** The word without the digits at its end: `support2` reads as `support`. */
function withoutEndDigits(word: string): string {
  let end = word.length;
  while (end > 0 && word[end - 1] >= '0' && word[end - 1] <= '9') end -= 1;
  return word.slice(0, end);
}

function looksLikeTheService(name: string): boolean {
  if (name.includes('aimeat')) return true;
  return name.split('-').some(part => SERVICE_WORDS.has(withoutEndDigits(part)));
}

/** Why a new account may not have this name, as a sentence, or null when it may. Says nothing about whether it is free. */
export function accountNameRefusal(config: Pick<AimeatConfig, 'protectAccountNames'>, name: string): string | null {
  const invalid = validateOwnerName(name);
  if (invalid) return invalid;
  if (config.protectAccountNames && looksLikeTheService(name)) return `Name "${name}" is reserved`;
  return null;
}

const recordKey = (hash: string): string => `names.retired.${hash[0]}`;
const hashesIn = (v: unknown): string[] =>
  Array.isArray((v as { hashes?: unknown } | null)?.hashes) ? (v as { hashes: string[] }).hashes : [];

async function hashOf(storage: Storage, nodeId: string, name: string): Promise<string> {
  return createHmac('sha256', await pseudonymKey(storage, nodeId)).update(`account-name\u0000${name}`).digest('hex').slice(0, 32);
}

/** Whether an account of this name was deleted while the node kept the names. Without the setting nothing is kept, and the answer is no. */
export async function accountNameRetired(
  storage: Storage, config: Pick<AimeatConfig, 'protectAccountNames' | 'nodeId'>, name: string,
): Promise<boolean> {
  if (!config.protectAccountNames) return false;
  const hash = await hashOf(storage, config.nodeId, name);
  return hashesIn((await storage.getMemory(`system@${config.nodeId}`, recordKey(hash)))?.value).includes(hash);
}

/**
 * Whether a new account cannot have this name because an account has it, or had it when it was deleted.
 * The owner table is read first: a deletion removes the account and keeps the name in one transaction,
 * so a name found free there is already kept when the deletion has just committed.
 */
export async function accountNameTaken(
  storage: Storage, config: Pick<AimeatConfig, 'protectAccountNames' | 'nodeId'>, name: string,
): Promise<boolean> {
  return !!await storage.getOwner(name) || accountNameRetired(storage, config, name);
}

/**
 * Makes the key the names are hashed with, when this node has none yet. Called before the erasure's transaction
 * opens: a key made inside it would be rolled back with it and stay in this process, and a hash written with it
 * would match nothing after a restart.
 */
export async function readyToRetireNames(
  storage: Storage, config: Pick<AimeatConfig, 'protectAccountNames' | 'nodeId'>,
): Promise<void> {
  if (config.protectAccountNames) await pseudonymKey(storage, config.nodeId);
}

/** Keeps the name of an account that is being deleted from the next one. Called in the erasure's transaction, after readyToRetireNames(). */
export async function retireAccountName(
  storage: Storage, config: Pick<AimeatConfig, 'protectAccountNames' | 'nodeId'>, name: string,
): Promise<void> {
  if (!config.protectAccountNames) return;
  const hash = await hashOf(storage, config.nodeId, name);
  await updateRecord<{ hashes: string[] }>(storage, `system@${config.nodeId}`, recordKey(hash), v => ({ hashes: hashesIn(v) }),
    cur => (cur.hashes.includes(hash) ? UNCHANGED : { hashes: [...cur.hashes, hash] }), { tag: 'account-names' });
}
