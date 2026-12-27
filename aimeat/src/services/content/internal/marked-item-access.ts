/**
 * @file src/services/content/internal/marked-item-access.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The list of marked content (risk-hold.ts) as each caller may read it. The list covers
 *   the whole account and every workspace the person decides for: stored files, memory records of the
 *   person and of every agent of theirs, direct messages, board posts, agent messages, workspace
 *   documents, comments and rows. Each of those has a read of its own with a word and a rule of its
 *   own, and the list's phrases, place and key are that item's words, so each is given under the read
 *   of its kind and never under the list's own word (storage:read).
 *
 *   A caller that may not read an item still gets the item in the list, with its status, its kinds
 *   and its counts, a ref that names nothing (`o:<hash>`) and what is missing (`hidden`): the word
 *   that shows it, with the address where the person allows it. That ref works in accept, unaccept and
 *   release (openRef), so a caller holding the word that decides can still decide on it.
 *
 *   The rule per kind:
 *     file, memory record   item-access.ts itemsSeen
 *     direct message        the owner's mailbox read (owner-scope/mailbox-reader.ts), or a message of the
 *                           caller's own with messages:read
 *     board post            the post's own read (boards-read/posts-page.ts boardPostForReader)
 *     agent message         that agent itself, and the person
 *     workspace item        organism:read and the workspace read
 * @structure RiskItemView · riskItemsAsSeen · openRef
 * @usage const items = await riskItemsAsSeen(deps, caller, await listRiskItemsFor(deps, caller));
 * @version-history
 *   2026-12-23 — A `o:<hash>` ref from a list that named a workspace item without its record's holder still opens.
 *   2026-12-23 — A hidden item keeps its `content_hash` and `partly_checked`, so a decision with its ref can
 *     name the words it is about (security review portion 41).
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 41, F-9240ab0ad0).
 */
import { createHash } from 'node:crypto';
import type { Storage } from '../../../storage/interface.js';
import type { AimeatConfig } from '../../../config.js';
import type { CallerContext } from '../../caller-context.js';
import { allowAddressFor } from '../../permission-ask.js';
import { mailboxReaderOf, MESSAGES_READ_AS_OWNER_SCOPE } from '../../owner-scope/mailbox-reader.js';
import { READ_AS_OWNER_SCOPE } from '../../owner-scope/scope-read.js';
import { boardPostForReader } from '../../boards-read/posts-page.js';
import { canReadWorkspace } from '../../place/access.js';
import { itemsSeen, readWord } from './item-access.js';
import type { RiskItem } from './risk-hold.js';
import type { ContentSource } from '../../content-record/types.js';

type Deps = { storage: Storage; config: AimeatConfig };

/** A marked item as one caller reads it: whole, or without what its own read would refuse. */
export type RiskItemView = Omit<RiskItem, 'subject_id'> & {
  subject_id?: string;
  /** The item's own read refuses this caller: its phrases, place, key and writer are left out. */
  hidden?: { needs?: string; allow_url?: string; one_press?: boolean };
};

/** The ref given in place of one that would name the item's key. */
const closedRef = (ref: string): string => `o:${createHash('sha256').update(ref).digest('hex').slice(0, 32)}`;

/** `file:<owner>:<key>` or `memory:<owner>:<key>` of a personal item; an ecosystem app's or an extension's identity holds one colon. */
function sourceOfId(id: string): ContentSource | null {
  const m = /^(file|memory):((?:eco:|ext:)?[^:]+):(.+)$/su.exec(id);
  return m ? { kind: m[1] as ContentSource['kind'], owner: m[2], key: m[3] } : null;
}

/** Whether the caller reads this item by its own kind's rule, and the word that is missing when it does not. */
type Seen = { seen: true } | { seen: false; needs?: string };

async function messageSeen(deps: Deps, caller: CallerContext, id: string): Promise<Seen> {
  if (mailboxReaderOf({ ...caller.auth }, deps.config.nodeId)) return { seen: true };
  if (caller.kind === 'app') return { seen: false, needs: 'messages:read' };
  const m = await deps.storage.getDirectMessage(id, caller.ownerGhii);
  const own = !!m && (m.recipientGhii === caller.principal || m.senderGhii === caller.principal);
  if (own) return caller.has('messages:read') ? { seen: true } : { seen: false, needs: 'messages:read' };
  return { seen: false, needs: MESSAGES_READ_AS_OWNER_SCOPE };
}

async function postSeen(deps: Deps, caller: CallerContext, rest: string): Promise<Seen> {
  const at = rest.indexOf(':');
  const who = { reader: caller.principal, viewer: caller.principal, auth: caller.auth };
  const read = await boardPostForReader(deps, who, rest.slice(0, at), rest.slice(at + 1));
  if ('post' in read) return { seen: true };
  return { seen: false, ...(caller.has('social:read') ? {} : { needs: 'social:read' }) };
}

async function personalSeen(deps: Deps, caller: CallerContext, id: string): Promise<Seen> {
  if (id.startsWith('dm:')) return messageSeen(deps, caller, id.slice(3));
  if (id.startsWith('board:')) return postSeen(deps, caller, id.slice('board:'.length));
  if (id.startsWith('agent-message:')) return { seen: id.startsWith(`agent-message:${caller.principal}:`) };
  return { seen: false };
}

/** What keeps this file or memory record from the caller: the word it lacks, or only the item's own rule. */
function missingFor(caller: CallerContext, s: ContentSource): string | undefined {
  if (!caller.has(readWord(s))) return readWord(s);
  return s.kind === 'memory' && caller.kind !== 'app' && !caller.has(READ_AS_OWNER_SCOPE) ? READ_AS_OWNER_SCOPE : undefined;
}

/** The list as this caller may read it, in the same order. The account holder in person gets it whole. */
export async function riskItemsAsSeen(deps: Deps, caller: CallerContext, items: readonly RiskItem[]): Promise<RiskItemView[]> {
  if (caller.inPerson) return [...items];
  const sources = items.map((it) => (it.where.kind === 'person' ? sourceOfId(it.subject_id) : null));
  const asked = sources.flatMap((s, i) => (s ? [{ s, i }] : []));
  const shown = await itemsSeen(deps, caller, asked.map((a) => a.s));
  const seenSource = new Map(asked.map((a, n) => [a.i, shown[n]]));
  const workspaces = new Map<string, Promise<boolean>>();
  const readsWorkspace = (org: string, ws: string): Promise<boolean> => {
    const k = `${org}/${ws}`;
    if (!workspaces.has(k)) {
      workspaces.set(k, (async () => {
        const organism = await deps.storage.getOrganism(org);
        return !!organism && canReadWorkspace(deps.storage, deps.config, organism, caller.auth.sub, caller.owner, caller.principal, ws);
      })());
    }
    return workspaces.get(k)!;
  };
  const seenOf = async (it: RiskItem, i: number): Promise<Seen> => {
    if (it.where.kind === 'workspace') {
      if (!caller.has('organism:read')) return { seen: false, needs: 'organism:read' };
      return { seen: await readsWorkspace(it.where.organism_id, it.where.ws) };
    }
    const s = sources[i];
    if (!s) return personalSeen(deps, caller, it.subject_id);
    if (seenSource.get(i)) return { seen: true };
    const needs = missingFor(caller, s);
    return { seen: false, ...(needs ? { needs } : {}) };
  };
  const out: RiskItemView[] = [];
  for (const [i, it] of items.entries()) {
    const s = await seenOf(it, i);
    if (s.seen) { out.push(it); continue; }
    const ask = s.needs && caller.kind === 'agent' ? allowAddressFor(deps.config.baseUrl, caller.principal, [s.needs]) : null;
    out.push({
      ref: closedRef(it.ref), where: it.where, status: it.status, kinds: it.kinds, marks: it.marks, accepted_marks: it.accepted_marks,
      since: it.since, point: it.point, ...(it.accepted ? { accepted: it.accepted } : {}),
      // A decision names the words it is about by their hash, which says nothing of them.
      ...(it.content_hash ? { content_hash: it.content_hash } : {}), ...(it.partly_checked ? { partly_checked: true as const } : {}),
      hidden: { ...(s.needs ? { needs: s.needs } : {}), ...(ask ?? {}) },
    });
  }
  return out;
}

/** The ref a list gave for a workspace item until 2026-12-23: the item's id without the holder of its record. */
const refWithoutHolder = (it: RiskItem): string => (it.where.kind === 'workspace' ? `w:${it.where.organism_id}:${it.where.ws}:${it.subject_id}` : it.ref);

/**
 * The ref an accept, unaccept or release names, with a `o:<hash>` one replaced by the item's own. One
 * from an older list gives that list's ref, and risk-hold.ts finds the record it is about.
 */
export async function openRef(ref: unknown, list: () => Promise<RiskItem[]>): Promise<unknown> {
  if (typeof ref !== 'string' || !ref.startsWith('o:')) return ref;
  const items = await list();
  return items.find((it) => closedRef(it.ref) === ref)?.ref ?? items.map(refWithoutHolder).find((r) => closedRef(r) === ref) ?? ref;
}
