/**
 * @file src/services/incident/erasure.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The erasure of an account in the Security page's incidents (security review portion 45,
 *   F-d3eeebaa40). The incident is the node's record, so it stays with its type, its time and the
 *   operator's decision, and names the erasure's pseudonym where it named the person:
 *   - every full identity of theirs, the account's and its agents' and ecosystem apps', in any text;
 *   - the bare account name in the fields that hold an account, and where a sentence quotes it.
 *   The refused upload of the person is their own content: the file is deleted, and the incident keeps
 *   its size and SHA-256. An incident of theirs in the bin is deleted for good.
 *
 *   WHAT KEEPS THE NAME. A case that is still open and acts by the bare name (a held name, a name an
 *   erasure keeps reserved): without it the operator could not decide. The incident of the reserved name
 *   loses it when the erasure finishes every step, which `includeReserved` says.
 *
 *   Called twice by services/owner/erasure.ts: in its transaction as a step, and after the commit for an
 *   incident recorded meanwhile, up to a line, so the next holder's incidents are not touched.
 * @structure forgetPersonInIncidents
 * @usage const n = await forgetPersonInIncidents(storage, { nodeId }, { name, ghii }, pseudonym);
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 45, F-d3eeebaa40).
 */
import type { Storage } from '../../storage/interface.js';
import { UNCHANGED } from '../record-cas.js';
import {
  SECURITY_INCIDENT_PREFIX, changeSecurityIncident, everySecurityIncident, securityOwner, type SecurityIncidentValue,
} from '../security-incident.js';

/** The incident type of services/owner/erasure-pending.ts; a literal, because that module imports the incidents. */
const RESERVED_NAME_TYPE = 'erasure_name_reserved';
/** The fields of an incident whose whole value is an account. */
const ACCOUNT_FIELDS = new Set(['actor', 'actor_name', 'owner', 'account', 'user', 'username', 'holder']);
const PAGE = 500;

export interface ForgetOptions {
  /** Only incidents created at or before this time. */
  line?: string;
  /** Take the name out of the incident of the reserved name too: the erasure finished every step. */
  includeReserved?: boolean;
}

/** Take the person out of every incident. Returns how many incidents changed; throws when one could not. */
export async function forgetPersonInIncidents(
  storage: Storage, config: { nodeId: string }, person: { name: string; ghii: string }, pseudonym: string, opts: ForgetOptions = {},
): Promise<number> {
  const rename = renamer(person, pseudonym);
  let changed = 0;
  for (const rec of await everySecurityIncident(storage, config)) {
    const value = rec.value as SecurityIncidentValue;
    if (opts.line && value.createdAt > opts.line) continue;
    if (!opts.includeReserved && isReservationOf(value, person.name)) continue;
    const file = value.quarantine_key;
    const theirs = !!file && rename.names(value.actor);
    // The file goes before the line that names it: when the store refuses, the step fails and the next run finds both.
    if (theirs) await storage.deleteStorageFile(rec.ownerGaii, file);
    const written = await changeSecurityIncident(storage, rec, cur => {
      const next = rename.incident(theirs ? { ...cur, quarantine_key: null, file_not_kept: 'erased' } : cur);
      return JSON.stringify(next) === JSON.stringify(cur) ? UNCHANGED : next;
    });
    if (written) changed++;
  }
  return changed + await dropBinned(storage, config, rename, opts);
}

/** An incident in the bin that names the person: a restore would bring them back, so it goes for good. */
async function dropBinned(storage: Storage, config: { nodeId: string }, rename: ReturnType<typeof renamer>, opts: ForgetOptions): Promise<number> {
  const owner = securityOwner(config.nodeId);
  const keys: string[] = [];
  for (let offset = 0; ; offset += PAGE) {
    const { items } = await storage.listAllDeletedMemory({ prefix: SECURITY_INCIDENT_PREFIX, ownerPrefix: owner, limit: PAGE, offset });
    for (const r of items) {
      const value = r.value as SecurityIncidentValue | null;
      if (r.ownerGaii !== owner || !value || (opts.line && value.createdAt > opts.line)) continue;
      if (JSON.stringify(rename.incident(value)) !== JSON.stringify(value)) keys.push(r.key);
    }
    if (items.length < PAGE) break;
  }
  for (const key of keys) await storage.deleteMemorySubtree(owner, key);
  return keys.length;
}

/** Whether this is the incident of the person's own reserved name, still waiting for the retry. */
function isReservationOf(value: SecurityIncidentValue, name: string): boolean {
  return value.type === RESERVED_NAME_TYPE && (value.entries ?? []).some(e => e.status === 'open' && e.id === name);
}

/** The replacements for one person: `names` tells whether a value is them, `incident` rewrites one. */
function renamer(person: { name: string; ghii: string }, pseudonym: string) {
  // An account name and a node id hold only a-z, 0-9 and a hyphen, so another account whose name ends or
  // starts the same way is not matched.
  const literal = person.ghii.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const full = new RegExp(`(?<![a-z0-9-])(?:(?:eco:)?[a-z0-9_.-]{1,64}#)?${literal}(?![a-z0-9-])`, 'g');
  const quoted = `"${person.name}"`;

  const names = (id: string): boolean => id === person.name || (id !== '' && id.replace(full, '') === '');
  const text = (s: string, bare: boolean): string => {
    const swapped = s.replace(full, pseudonym);
    return bare ? swapped.split(quoted).join(`"${pseudonym}"`) : swapped;
  };
  const walk = (v: unknown, bare: boolean): unknown => {
    if (typeof v === 'string') return text(v, bare);
    if (Array.isArray(v)) return v.map(x => walk(x, bare));
    if (!v || typeof v !== 'object') return v;
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [
      text(k, false), bare && x === person.name && ACCOUNT_FIELDS.has(k) ? pseudonym : walk(x, bare),
    ]));
  };
  const incident = (value: SecurityIncidentValue): SecurityIncidentValue => {
    const deciding = (value.names ?? []).some(n => n.status === 'open' && n.name === person.name);
    const next = walk(value, !deciding) as SecurityIncidentValue;
    if (deciding) return next;
    return {
      ...next,
      // The caller's display name of the account, which can differ from the account name.
      ...(names(value.actor) && value.actor_name ? { actor_name: pseudonym } : {}),
      ...(next.names ? { names: next.names.map(n => (n.name === person.name ? { ...n, name: pseudonym } : n)) } : {}),
      ...(value.type === RESERVED_NAME_TYPE ? reserved(next, person.name, pseudonym) : {}),
    };
  };
  return { names, incident };
}

/** The incident of a reserved name has the name as the entry's id, in its `where` and in the page's values. */
function reserved(value: SecurityIncidentValue, name: string, pseudonym: string): Partial<SecurityIncidentValue> {
  const swap = <P extends Record<string, string | number>>(p: P | undefined): P | undefined => (p?.name === name ? { ...p, name: pseudonym } : p);
  return {
    ...(value.params ? { params: swap(value.params) } : {}),
    entries: (value.entries ?? []).map(e => (e.id === name
      ? { ...e, id: pseudonym, where: e.where.endsWith(`.${name}`) ? `${e.where.slice(0, -name.length)}${pseudonym}` : e.where, params: swap(e.params) }
      : e)),
  };
}
