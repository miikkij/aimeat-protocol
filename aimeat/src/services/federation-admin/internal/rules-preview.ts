/**
 * @file src/services/federation-admin/internal/rules-preview.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The difference between the rules of a network in force and the roles its workspace holds
 *   now, before they are published (Jouni, 2026-12-23): each role added, removed and changed, field by
 *   field and in words, with how many servers hold it, and a digest of exactly the roles that would be
 *   signed. A publish that names the digest signs those roles and no others (operations.ts publishRulesOp).
 *
 *   Pure functions over checked roles (operations.ts cleanRoles): nothing here reads or writes.
 * @structure RoleChange · RulesPreview · roleChanges() · rulesDigest() · rulesPreview() · changesInWords()
 * @usage
 *   const preview = rulesPreview(network, roles);
 *   if (preview.digest !== asked) return refuse(409, 'RULES_CHANGED', changesInWords(preview.changes), preview);
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 47).
 */
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { ROLE_FLAG_NAMES, type NetworkRole, type RoleFlags } from '../../federation/network/documents.js';
import { isLiveMember, type HubNetwork } from '../../federation/network/store.js';

/** One field of a role that differs; a field the role does not have is null. A flag is `flags.<name>`. */
export interface RoleFieldChange { field: string; from: unknown; to: unknown }

export interface RoleChange {
  role: string;
  name: string;
  change: 'added' | 'removed' | 'changed';
  /** The servers that hold the role now. */
  members: number;
  fields: RoleFieldChange[];
  /** The change as one English sentence, for a reader with no screen. */
  text: string;
}

/** A type and not an interface, so the routes and the tool pass it on as an answer's data. */
export type RulesPreview = {
  network: string;
  rules_version: number;
  next_version: number;
  /** Names exactly these roles, over exactly the rules in force: a publish takes it as `digest`. */
  digest: string;
  changes: RoleChange[];
};

const FIELDS: readonly (keyof NetworkRole)[] = ['name', 'tier', 'ttl_days', 'connects_to'];
const LATER_FIELDS: readonly (keyof NetworkRole)[] = ['own_nodes', 'join', 'calls'];
/** Equal as stored JSON: PostgreSQL answers an object with its keys in another order. */
const plain = (v: unknown): unknown => JSON.parse(JSON.stringify(v ?? null));
const same = (a: unknown, b: unknown): boolean => isDeepStrictEqual(plain(a), plain(b));

/** The fields of `after` that differ from `before`. A flag that is not named is off. */
function fieldChanges(before: NetworkRole | null, after: NetworkRole | null): RoleFieldChange[] {
  const of = (names: readonly (keyof NetworkRole)[]): RoleFieldChange[] => names
    .filter(f => !same(before?.[f], after?.[f]))
    .map(f => ({ field: f, from: before?.[f] ?? null, to: after?.[f] ?? null }));
  const on = (r: NetworkRole | null, f: keyof RoleFlags): boolean => r?.flags[f] === true;
  return [
    ...of(FIELDS),
    ...ROLE_FLAG_NAMES.filter(f => on(before, f) !== on(after, f)).map(f => ({ field: `flags.${f}`, from: on(before, f), to: on(after, f) })),
    ...of(LATER_FIELDS),
  ];
}

const FLAG_WORDS: Record<keyof RoleFlags, string> = {
  shareCatalogue: 'the catalogue', replicateMemory: 'replication', allowRouting: 'routing', allowMessaging: 'messages',
  allowBroadcast: 'broadcasts', allowSettlement: 'settlement', allowFederatedAuth: 'sign-in',
};

/** What a field says with this value, in words. */
function valueWords(field: string, v: unknown): string {
  if (field.startsWith('flags.')) return `${FLAG_WORDS[field.slice(6) as keyof RoleFlags]} ${v ? 'on' : 'off'}`;
  switch (field) {
    case 'name': return `the name "${String(v)}"`;
    case 'tier': return `the level ${String(v)}`;
    case 'ttl_days': return `a membership of ${String(v)} days`;
    case 'connects_to': return v === '*' ? 'connections to every role' : (v as string[]).length ? `connections to ${(v as string[]).join(', ')}` : 'connections to no role';
    case 'join': return v === 'open' ? 'any server may join without a code' : 'a server joins only with a code';
    case 'calls': return v === null ? 'its people may call every tool the role\'s switches allow' : (v as string[]).length ? `its people may call only ${(v as string[]).join(', ')}` : 'its people may call no tool';
    case 'own_nodes': {
      const own = v as NetworkRole['own_nodes'] | null;
      return own ? `each person may attach ${own.max} own nodes (${own.kinds.join(', ')}) in the role ${own.as_role}` : 'nobody may attach own nodes';
    }
    default: return JSON.stringify(v);
  }
}

const servers = (n: number): string => (n === 1 ? '1 server' : `${n} servers`);

function inWords(c: Omit<RoleChange, 'text'>): string {
  if (c.change === 'removed') return `Removed: the role "${c.name}" (${c.role}). ${c.members ? `${servers(c.members)} in this role lose the links the network gave.` : 'No server holds it.'}`;
  // An added role says everything it gives; what it does not give is off.
  const said = c.fields.filter(f => c.change === 'changed' || (f.field !== 'name' && f.to !== null));
  if (c.change === 'added') return `Added: the role "${c.name}" (${c.role}): ${said.map(f => valueWords(f.field, f.to)).join('; ')}.`;
  return `Changed: the role "${c.name}" (${c.role}, ${servers(c.members)}): ${said.map(f => `${valueWords(f.field, f.to)} (before: ${valueWords(f.field, f.from)})`).join('; ')}.`;
}

/**
 * The roles of `before` and `after` that differ. The order of the list counts only where it decides:
 * a server that joins without a code gets the first open role (admission.ts openJoinInvite).
 */
export function roleChanges(before: HubNetwork, after: NetworkRole[]): RoleChange[] {
  const live = before.members.filter(m => isLiveMember(m));
  const was = new Map(before.roles.map(r => [r.id, r]));
  const is = new Map(after.map(r => [r.id, r]));
  const out: Array<Omit<RoleChange, 'text'>> = [];
  for (const id of new Set([...was.keys(), ...is.keys()])) {
    const [a, b] = [was.get(id) ?? null, is.get(id) ?? null];
    const fields = fieldChanges(a, b);
    if (a && b && fields.length === 0) continue;
    out.push({ role: id, name: (b ?? a)!.name, change: !a ? 'added' : !b ? 'removed' : 'changed', members: live.filter(m => m.role === id).length, fields });
  }
  const changes = out.map(c => ({ ...c, text: inWords(c) }));
  const [openBefore, openAfter] = [before.roles.find(r => r.join === 'open'), after.find(r => r.join === 'open')];
  if (openBefore && openAfter && openBefore.id !== openAfter.id && is.get(openBefore.id)?.join === 'open' && was.get(openAfter.id)?.join === 'open') {
    changes.push({
      role: openAfter.id, name: openAfter.name, change: 'changed', members: live.filter(m => m.role === openAfter.id).length,
      fields: [{ field: 'first_open', from: false, to: true }],
      text: `Changed: a server that joins without a code gets the role "${openAfter.name}" (${openAfter.id}), before "${openBefore.name}" (${openBefore.id}).`,
    });
  }
  return changes;
}

/** Names the roles a publish would sign, in their order, over the rules version in force. */
export const rulesDigest = (net: Pick<HubNetwork, 'id' | 'rulesVersion'>, roles: NetworkRole[]): string =>
  createHash('sha256').update(JSON.stringify({ network: net.id, rules_version: net.rulesVersion, roles })).digest('hex');

export function rulesPreview(net: HubNetwork, roles: NetworkRole[]): RulesPreview {
  return { network: net.id, rules_version: net.rulesVersion, next_version: net.rulesVersion + 1, digest: rulesDigest(net, roles), changes: roleChanges(net, roles) };
}

/** The changes as text for an answer that has only text; a long one is cut, and the preview has it all. */
export function changesInWords(changes: RoleChange[], max = 4000): string {
  const text = changes.length ? changes.map(c => c.text).join(' ') : 'Nothing differs from the rules in force.';
  return text.length > max ? `${text.slice(0, max)}… (the preview shows the rest)` : text;
}
