/**
 * @file contacts.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Framework-agnostic core for the per-owner CONTACTS (address book), shared by the
 *   REST routes (src/routes/contacts.ts) and the MCP tools (src/mcp/contacts.ts).
 *
 *   The address book is a PROJECTION over three sources, never a table of its own:
 *     1. contact-consent rows (the DM first-contact gate) — `origin` marks how a row arrived
 *        ('message' = the gate created it reactively; 'saved' = explicitly added here),
 *     2. the owner's DM conversation peers, so an outbound-only thread is a contact too,
 *     3. contact records (models/outbound-schemas.ts) — a PERSON, who may have no identity on
 *        this node at all. That is the only source that carries a name and an address.
 *
 *   The rule the first two sources live under is unchanged: nothing about a node identity is
 *   cached on a row. Display names are resolved at read time from the identity's own record, so
 *   they cannot go stale. The third source is different data with a different provenance — it is
 *   what the OWNER knows about someone the node does not have, there is no profile for it to
 *   drift from, and it never overwrites one. When such a person later PROVES that address here,
 *   promoteContactsForVerifiedEmail links the two and the projection collapses them into one row.
 *
 *   Email lookup is EXACT-match only via the same privacy-preserving hash the invite flow uses, and
 *   each account has 20 in 10 minutes, a save by email included (services/email/lookup-limit.ts).
 * @structure ContactsError; normalizeContactId; resolveDisplayNames;
 *   listContactsMerged; addContact (identity | person); updatePersonContact; removeContact;
 *   resolveContactEmail; resolveOwnerByVerifiedEmail; promoteContactsForVerifiedEmail.
 * @usage const { contacts } = await listContactsMerged(storage, config, ownerGhii, { q });
 * @version-history
 *   2026-12-26 — An edit of a person that is over a limit of the card answers that refusal (security review portion 78).
 *   2026-12-26 — An unlisted agent hidden from the caller (visibility.hide_unlisted_agents) is refused as
 *     one that does not exist (known/agent.ts).
 *   2026-12-25 — A saved address is linked only while the account that proved it stands (security review
 *     portion 59, F-e8f33f27eb).
 *   2026-12-25 — An identity whose account is gone is not saved, a contact the book already has included
 *     (security review, item E2).
 *   2026-12-25 — A contact is accepted only while both accounts stand; one erased meanwhile answers
 *     CONTACT_NOT_FOUND (security review, item 51.4b).
 *   2026-12-24 — An identity is saved, and a removed contact keeps its messaging state, for the account
 *     that asked or not at all (security review, item 51.4b).
 *   2026-12-24 — A person is saved for the account that asked, or not at all (security review portion 51,
 *     change-prover).
 *   2026-12-23 — An agent that reads the book with the owner's correspondence is noted as a delegated
 *     read (security review portion 38, F-910faa33af).
 *   2026-12-22 — A removed person's unsubscribe and bounce stop stay with the address, and the link to
 *     a newly proven account writes that column only (security review portion 37, F-7c897d908f, F-b298e16a4a).
 *     Saving or removing a contact never writes over a block made meanwhile (F-244f9e874c).
 *     include 'invites' names the invitation's id, which cancels it (C10).
 *   2026-11-04 — The running mail service is read from nodeContext() (services/node-context.ts) in place of
 *     getActiveEmailService (codebase analysis 2026-11-03, item D-i).
 *   v2.7.1 — 2026-10-31 — removeContact refuses a blocked contact (409 BLOCKED) before it removes
 *     anything. A linked person's card and the app handles had been removed first and the 409 came
 *     after, so the refusal left a removal half done (secaudit 2026-10-31 inv-15).
 *   v2.7.0 — 2026-10-26 — A fourth source on a node with members see each other on (services/contact/colleagues.ts):
 *     every other person of the node, origin 'colleague', capped at 2000 and reported in `truncated`.
 *     listContactsFor takes the config instead of the node id, to read the setting.
 *   v2.6.1 — 2026-10-16 — removeContact reads the conversation before it removes anything and lets a
 *     failed read propagate: a failed read had been taken as "no history" and the consent row with
 *     its gate state was deleted (QA audit F2-06).
 *   v2.6.0 — 2026-10-05 — listContactsFor(storage, nodeId, auth, query): the address book as one caller
 *     sees it, which GET /v1/contacts and aimeat_contact_list both call (secaudit 2026-10, M6).
 *   v2.5.0 — 2026-10-01 — withoutCorrespondence(row): the same row with the conversation columns empty,
 *     for a caller reading the book on contacts:read that may not read the owner's mailbox.
 *   v2.4.1 — 2026-09-26 — The inviter's and a resolved owner's account names come from localAccountName (utils/gaii.ts), which keeps an identity of another node whole, so it never names the local namesake (secaudit 2026-09, F-1).
 *   v2.4.0 — 2026-09-25 — resolveContactEmail takes the asker, and it and a save by email both count
 *     against the account's 20 lookups in 10 minutes before the address is read (ContactsError 429
 *     RATE_LIMITED, `details.retry_after_sec`). The limit sat on the resolve door alone.
 *   v2.3.0 — 2026-09-13 — sendToContact passes a failed send on as SEND_FAILED (502, or 503 when the
 *     node has no transport) with the send-log row in `details`, the answer POST /v1/outbound/send
 *     gives since the same day. The app is told the row, never the address.
 *   v2.2.0 — 2026-09-06 — Pure extraction: the identity classification (`contactKind`, now
 *     `identityKind`) and the local existence check move to services/account-name/local-identity.ts, so the DM
 *     send path can ask the same question instead of checking only the owner. No behaviour here.
 *   v2.1.0 — 2026-08-30 — The Contacts page in the poster face. Every row carries the last message
 *     (when, first line, who wrote it, how many), an agent's or an app's owner, and on request the
 *     organisms shared with the person (include 'together') and the owner's open invitation to a
 *     person with no account (include 'invites'). The owner is no longer listed in their own book.
 *   v2.0.0 — 2026-08-17 — TARGET-063. Third source (people the node does not have, kind 'mail'),
 *     display names for agents and ecosystem apps (nine agent rows read back `null` before this),
 *     existence checks for GAII/GEAI on save (a contact naming a nonexistent app was accepted),
 *     and promotion on verified email. listContactsMerged now returns { contacts, truncated }.
 *   v1.1.0 — 2026-07-19 — Add resolveOwnerByVerifiedEmail: verified-email → owner handle for
 *     email-or-handle connect (device-auth --owner), reading the full match set to assert the
 *     one-verified-email-per-account invariant instead of silently picking.
 *   v1.0.0 — 2026-07-16 — Initial: merged list, proactive save, gate-safe remove, email resolve.
 */
import type { AimeatConfig } from '../config.js';
import type { Storage, ContactConsentRecord } from '../storage/interface.js';
import type { OutboundContactRecord, OutboundContactLink } from '../models/outbound-schemas.js';
import { conversationIdFor } from '../utils/messaging.js';
import { agentAddressHidden } from './known/agent.js';
import { emitChange } from './event-bus.js';
import { inviteEmailHash } from './invitations.js';
import { nodeContext } from './node/context.js';
import { ensureContact, removeOutboundContact, updateContactCard, sendOutbound, OutboundError } from './outbound/outbound-service.js';
import { accountGone, requireSenderAccount } from './outbound/sender-account.js';
import { holdOn, whileAccountsStand } from './account/late-write.js';
import { accountMark, isSameAccount } from './account/mark.js';
import { revokeContactHandles } from './contact/handles.js';
import { parseGaiiLoose, localAccountName, ownerCoordinate } from '../utils/gaii.js';
import { scopeIsCovered } from '../utils/scope-coverage.js';
import { mailboxReaderOf, noteDelegatedRead, type MailboxPrincipal } from './owner/mailbox-reads.js';
import {
  MAIL_PREFIX, identityKind, isIdentityShaped, localIdentityExists, type IdentityKind,
} from './account-name/local-identity.js';
import { logger } from '../utils/logger.js';
import { isValidEmail } from '../utils/email-validator.js';
import type { ConversationSummary } from '../storage/repositories/direct-message.repository.js';
import { sharedOrganisms, SHARED_LOOKUP_CAP, type SharedOrganism } from './contact/contacts-together.js';
import { pendingContactInvitation } from './contact/invitations.js';
import { takeEmailLookup } from './email/lookup-limit.js';
import { membersSeeEachOther, nodeColleagues } from './contact/colleagues.js';
import type { GHIIRecord } from '../storage/types/identity.js';

/**
 * How many contact RECORDS the projection folds in. The consent sources are naturally bounded by
 * who has messaged the owner; this one is a registry an app may write to in bulk, so it is the
 * source that can actually grow without limit. The cap is reported rather than applied silently:
 * an address book that quietly stops at N reads as "this is everyone".
 */
const MAX_PERSON_ROWS = 2000;

/** How many colleagues the projection folds in on a node with members see each other on. The same
 *  reasoning as the contact records: a large company node grows this source, and the cap is reported. */
const MAX_COLLEAGUE_ROWS = 2000;

/** A validation/precondition failure the caller maps to its own error shape (HTTP envelope / MCP text). */
export class ContactsError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: unknown) {
    super(message);
    this.name = 'ContactsError';
  }
}

/** The address-book id for a contact record. */
export const mailContactId = (recordId: string): string => `${MAIL_PREFIX}${recordId}`;

/** The contact-record id behind a `mail:` address-book id, or null if that is not one. */
export const mailRecordId = (contactId: string): string | null =>
  contactId.startsWith(MAIL_PREFIX) ? contactId.slice(MAIL_PREFIX.length) : null;

/** Normalize a save target: a bare local owner name becomes a full GHII; everything else passes
 *  through (GAII/GEAI/full GHII/`mail:`). */
export function normalizeContactId(raw: string, nodeId: string): string {
  const s = raw.trim();
  if (s.startsWith(MAIL_PREFIX)) return s;
  if (!s.includes('@') && !s.includes('#') && !s.startsWith('eco:')) return `${s.toLowerCase()}@${nodeId}`;
  return s;
}

export interface ContactRow {
  contact_id: string;
  kind: IdentityKind;
  /** The name to SHOW. A node identity's own profile name wins; a person's is what the owner wrote. */
  display_name: string | null;
  /** What the owner wrote, kept beside the profile name rather than replaced by it. */
  saved_name: string | null;
  email: string | null;
  note: string | null;
  tags: string[];
  links: OutboundContactLink[];
  relation: string | null;
  state: string | null;
  origin: string;
  has_messages: boolean;
  created_at: string | null;
  updated_at: string | null;
  /** The person an agent or an app belongs to (their GHII). Null for a person. */
  owner: string | null;
  last_message_at: string | null;
  /** The first line of the last message exchanged, trimmed. */
  last_message: string | null;
  /** Who wrote the last message. */
  last_sender: string | null;
  message_count: number;
  conversation_id: string | null;
  /** Organisms both are active members of. Present only with include 'together'. */
  shared_organisms?: SharedOrganism[];
  /** The owner's open invitation to this person, who has no account here; `id` is what cancels it
   *  (cancelContactInvitation). Present only with include 'invites', and only on `mail` rows. */
  invitation?: { id: string; created_at: string; expires_at: string } | null;
}

/** What a listing may add beyond the rows: `together` (shared organisms per person, one query
 *  each, capped) and `invites` (the owner's open invitation per person without an account). */
export type ContactInclude = 'together' | 'invites';
export function parseContactInclude(raw: unknown): Set<ContactInclude> {
  const out = new Set<ContactInclude>();
  for (const part of String(raw ?? '').split(',')) {
    const p = part.trim();
    if (p === 'together' || p === 'invites') out.add(p);
  }
  return out;
}

/** Fields every row carries about its conversation with the owner, from the summary the
 *  conversations list already holds. Rows without a thread carry the empty shape. */
function messageOf(conv: ConversationSummary | undefined): Pick<ContactRow, 'has_messages' | 'last_message_at' | 'last_message' | 'last_sender' | 'message_count' | 'conversation_id'> {
  if (!conv) return { has_messages: false, last_message_at: null, last_message: null, last_sender: null, message_count: 0, conversation_id: null };
  const first = String(conv.lastMessage ?? '').split(/\r?\n/).map(l => l.trim()).find(Boolean) ?? '';
  return {
    has_messages: true,
    last_message_at: conv.updatedAt,
    last_message: first.length > 160 ? `${first.slice(0, 159)}…` : first || null,
    last_sender: conv.lastSenderGhii || null,
    message_count: conv.messageCount,
    conversation_id: conv.conversationId,
  };
}

/**
 * The same row with the conversation columns empty: no message text, no sender, no time, no count,
 * no conversation id. For a caller reading the book on contacts:read that may not read the owner's
 * mailbox (routes/contacts.ts decides). Those columns are the owner's correspondence, and a word that
 * reads names and accounts does not carry it. `has_messages` stays: the row is in the book because
 * a conversation exists (origin 'message'), so the flag tells nothing the row does not.
 */
export function withoutCorrespondence(row: ContactRow): ContactRow {
  return { ...row, last_message_at: null, last_message: null, last_sender: null, message_count: 0, conversation_id: null };
}

/** The person behind an agent or an app id, as a GHII; null for anything else. */
function ownerOf(id: string): string | null {
  const kind = identityKind(id);
  if (kind !== 'gaii' && kind !== 'geai') return null;
  const p = parseGaiiLoose(id);
  return p.owner && p.node ? `${p.owner}@${p.node}` : null;
}

/**
 * Resolve display names for every kind that has one, in one parallel sweep (contact lists are small).
 *
 * Agents and ecosystem apps were left out of the first version because only GHIIs have a
 * `GHIIRecord`; the consequence was that every agent row in every address book read back `null`,
 * so the list showed a raw `bot#alice@node` where a name was meant to be. Each kind has its own
 * record with its own `displayName` — the lookup just has to ask the right one.
 */
async function resolveDisplayNames(storage: Storage, ids: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const unique = [...new Set(ids)];
  await Promise.all(unique.map(async (id) => {
    try {
      const kind = identityKind(id);
      if (kind === 'ghii') {
        const rec = await storage.getGHII(id);
        if (rec?.displayName) out.set(id, rec.displayName);
      } else if (kind === 'gaii') {
        // The same name GET /v1/agents/:gaii serves unauthenticated — public by design.
        const rec = await storage.getAgent(id);
        if (rec?.displayName) out.set(id, rec.displayName);
      } else if (kind === 'geai') {
        const rec = await storage.getEcosystemApp(id);
        if (rec?.displayName) out.set(id, rec.displayName);
      }
    } catch (err) { logger.warn('resolveDisplayNames: display names are best-effort', { error: String(err) }); }
  }));
  return out;
}

/** An empty card, so every row has the same shape whether or not a person record backs it. */
function blankCard(): Pick<ContactRow, 'saved_name' | 'email' | 'note' | 'tags' | 'links' | 'relation'> {
  return { saved_name: null, email: null, note: null, tags: [], links: [], relation: null };
}

/** What the owner knows about this person, lifted off a contact record. */
function cardOf(rec: OutboundContactRecord): ReturnType<typeof blankCard> {
  return {
    saved_name: rec.name || null,
    email: rec.email,
    note: rec.notes,
    tags: rec.tags ?? [],
    links: rec.links ?? [],
    relation: rec.relation,
  };
}

/**
 * A saved person as the ADDRESS BOOK shows them.
 *
 * The stored record carries three things this shape deliberately drops. `optOutToken` is the
 * recipient's own capability (whoever holds it can unsubscribe them). `emailHash` is the
 * server-internal promotion key. The bounce and suppression counters are delivery state, which
 * belongs to the outbound surface and means nothing about a person nobody mails. Projecting here
 * rather than in each route is what stops the next surface from spreading the record and leaking
 * all three at once.
 */
export interface PersonView {
  contact_id: string;
  name: string;
  email: string;
  /** The identity this person turned out to be, once they proved the address here. */
  ghii: string | null;
  note: string | null;
  tags: string[];
  links: OutboundContactLink[];
  relation: string | null;
  created_at: string;
  updated_at: string;
}

/** The only way a contact record leaves the address book. */
export function personView(rec: OutboundContactRecord): PersonView {
  return {
    contact_id: rec.ghii ?? mailContactId(rec.id),
    name: rec.name,
    email: rec.email,
    ghii: rec.ghii,
    note: rec.notes,
    tags: rec.tags ?? [],
    links: rec.links ?? [],
    relation: rec.relation,
    created_at: rec.createdAt,
    updated_at: rec.updatedAt,
  };
}

export interface MergedContacts {
  contacts: ContactRow[];
  /** True when contact records were left out because there are more than the projection folds. */
  truncated: boolean;
}

/**
 * The merged address book: consent rows ∪ DM conversation peers ∪ contact records, enriched with
 * kind + display name. `state` narrows to one consent state (default hides blocked); `q` filters
 * on id/display name/email (case-insensitive substring).
 *
 * A contact record that has been linked to an identity does NOT get its own row: its card is
 * attached to that identity's row instead, and the row is created if neither of the first two
 * sources produced one. That is what stops the same person appearing twice once they join.
 */
/**
 * The address book as one caller sees it: what GET /v1/contacts and the MCP tool aimeat_contact_list
 * both answer. The owner in person, or an app reading their mailbox, sees the correspondence on each
 * row; anything else acting for them does not. `together` (the organisms each person and the owner
 * share) needs organism:read unless it is the owner in person. One implementation: the tool reached
 * this through the route over loopback HTTP until 2026-10-05 (secaudit 2026-10, M6).
 */
export async function listContactsFor(
  storage: Storage, config: Pick<AimeatConfig, 'nodeId' | 'membersSeeEachOther'>,
  auth: MailboxPrincipal,
  query: { q?: unknown; state?: unknown; include?: unknown },
): Promise<{ contacts: ContactRow[]; total: number; truncated: boolean }> {
  const nodeId = config.nodeId;
  const reader = mailboxReaderOf(auth, nodeId);
  const include = parseContactInclude(query.include);
  if (reader?.kind !== 'owner' && !scopeIsCovered(auth.scopes ?? [], 'organism:read')) include.delete('together');
  const { contacts, truncated } = await listContactsMerged(storage, ownerCoordinate(auth, nodeId), {
    state: typeof query.state === 'string' ? query.state as ContactConsentRecord['state'] : undefined,
    q: typeof query.q === 'string' ? query.q : undefined,
    include,
    colleagues: membersSeeEachOther(config) ? await nodeColleagues(storage, nodeId) : undefined,
  });
  if (reader) noteDelegatedRead(reader, 'contacts', { count: contacts.length });
  const rows = reader ? contacts : contacts.map(withoutCorrespondence);
  return { contacts: rows, total: rows.length, truncated };
}

export async function listContactsMerged(
  storage: Storage, ownerGhii: string,
  opts?: { state?: ContactConsentRecord['state']; q?: string; include?: Iterable<ContactInclude>; colleagues?: GHIIRecord[] },
): Promise<MergedContacts> {
  const include = new Set(opts?.include ?? []);
  const [rows, conversations, people] = await Promise.all([
    storage.listContacts(ownerGhii, opts?.state ? { state: opts.state } : undefined),
    storage.listConversations(ownerGhii).catch(err => { logger.warn('listContactsMerged: continuing after a suppressed failure', { error: String(err) }); return []; }),
    // A consent-state filter is a question about the DM gate, which a person with no identity
    // has never been through. Asking for one is asking for identities only.
    opts?.state
      ? Promise.resolve([] as OutboundContactRecord[])
      : storage.listOutboundContacts({ ownerGhii, limit: MAX_PERSON_ROWS + 1 })
          .catch(err => { logger.warn('listContactsMerged: continuing after a suppressed failure', { error: String(err) }); return []; }),
  ]);
  const byId = new Map(rows.map(c => [c.contactId, c]));
  const convByPeer = new Map(conversations.filter(c => c.peerGhii).map(c => [c.peerGhii, c]));
  const messaged = new Set(convByPeer.keys());

  let truncated = people.length > MAX_PERSON_ROWS;
  // Names already in hand (a colleague's record), so the sweep below does not read them one by one.
  const knownNames = new Map<string, string>();
  const personRows = truncated ? people.slice(0, MAX_PERSON_ROWS) : people;
  if (truncated) {
    logger.warn('listContactsMerged: contact records capped', { ownerGhii, cap: MAX_PERSON_ROWS, found: people.length });
  }
  // Cards for people who DO have an identity here, keyed by it — these merge onto an identity row.
  const cardByIdentity = new Map<string, OutboundContactRecord>();
  for (const p of personRows) if (p.ghii) cardByIdentity.set(p.ghii, p);

  const out: ContactRow[] = [];
  type Base = Pick<ContactRow, 'contact_id' | 'kind' | 'state' | 'origin' | 'created_at' | 'updated_at'>;
  const emit = (id: string, base: Base) => {
    const card = cardByIdentity.get(id);
    out.push({ ...base, ...(card ? cardOf(card) : blankCard()), ...messageOf(convByPeer.get(id)), owner: ownerOf(id), display_name: null });
  };

  for (const c of rows) {
    if (!opts?.state && c.state === 'blocked') continue;   // hidden unless explicitly requested
    // The operator's welcome message once gave an owner a consent row with themselves; a person
    // is not a contact of their own.
    if (c.contactId === ownerGhii) continue;
    emit(c.contactId, {
      contact_id: c.contactId, kind: identityKind(c.contactId),
      state: c.state, origin: c.origin ?? 'message',
      created_at: c.createdAt, updated_at: c.updatedAt,
    });
  }
  if (!opts?.state) {
    // Conversation peers without a consent row (e.g. outbound-only threads) are contacts too.
    for (const peer of messaged) {
      if (byId.has(peer) || peer === ownerGhii) continue;
      emit(peer, {
        contact_id: peer, kind: identityKind(peer), state: null, origin: 'message',
        created_at: null, updated_at: null,
      });
    }
    // Colleagues, when the node has members see each other on (services/contact/colleagues.ts): every other
    // person of the node, origin 'colleague'. `byId` keeps a blocked colleague out, as below. A saved
    // card merges onto the row through emit(). Capped like the contact records, and reported.
    if (opts?.colleagues) {
      const emitted = new Set(out.map(r => r.contact_id));
      const others = opts.colleagues.filter(p => p.ghii !== ownerGhii && !byId.has(p.ghii) && !emitted.has(p.ghii));
      if (others.length > MAX_COLLEAGUE_ROWS) {
        truncated = true;
        logger.warn('listContactsMerged: colleagues capped', { ownerGhii, cap: MAX_COLLEAGUE_ROWS, found: others.length });
      }
      for (const p of others.slice(0, MAX_COLLEAGUE_ROWS)) {
        if (p.displayName) knownNames.set(p.ghii, p.displayName);
        emit(p.ghii, {
          contact_id: p.ghii, kind: 'ghii', state: null, origin: 'colleague',
          created_at: null, updated_at: null,
        });
      }
    }
    // Contact records: a person with no identity here gets their own row; one who HAS an identity
    // was already merged onto it above, unless neither of the first two sources produced that row.
    //
    // `byId` and not `seen` is what makes the block hold. A blocked identity is deliberately absent
    // from `out`, so testing only what was emitted would let this source put the row back — the
    // owner blocks someone, later writes their address down, and they reappear. Any identity the
    // consent table knows about has already been decided on above, whichever way it went.
    const seen = new Set(out.map(r => r.contact_id));
    for (const p of personRows) {
      const id = p.ghii ?? mailContactId(p.id);
      if (seen.has(id) || byId.has(id)) continue;
      seen.add(id);
      out.push({
        contact_id: id, kind: identityKind(id), display_name: null,
        ...cardOf(p),
        state: null, origin: 'saved', ...messageOf(convByPeer.get(id)), owner: null,
        created_at: p.createdAt, updated_at: p.updatedAt,
      });
    }
  }
  const names = await resolveDisplayNames(storage, out.map(r => r.contact_id).filter(id => !knownNames.has(id)));
  // The identity's own name wins where there is one; the owner's note is what is left.
  for (const r of out) r.display_name = knownNames.get(r.contact_id) ?? names.get(r.contact_id) ?? r.saved_name ?? null;

  if (include.has('together')) {
    const shared = await sharedOrganisms(storage, ownerGhii, out.filter(r => r.kind === 'ghii').map(r => r.contact_id));
    for (const r of out) if (r.kind === 'ghii') r.shared_organisms = shared.get(r.contact_id) ?? [];
  }
  if (include.has('invites')) {
    // One query per person without an account, under the same cap the shared-organisms column has.
    const inviter = localAccountName(ownerGhii);
    let looked = 0;
    for (const r of out) {
      if (r.kind !== 'mail') continue;
      if (!r.email || looked >= SHARED_LOOKUP_CAP) { r.invitation = null; continue; }
      looked++;
      const inv = await pendingContactInvitation(storage, inviter, r.email)
        .catch(err => { logger.warn('listContactsMerged: invitations are best-effort', { error: String(err) }); return null; });
      r.invitation = inv ? { id: inv.id, created_at: inv.createdAt, expires_at: inv.expiresAt } : null;
    }
  }

  const q = (opts?.q ?? '').trim().toLowerCase();
  const contacts = q
    ? out.filter(r => r.contact_id.toLowerCase().includes(q)
      || (r.display_name ?? '').toLowerCase().includes(q)
      || (r.saved_name ?? '').toLowerCase().includes(q)
      || (r.email ?? '').toLowerCase().includes(q))
    : out;
  return { contacts, truncated };
}

/** What the caller wants saved: an identity on some node, or a person who may have none. */
export type AddContactInput =
  | { contact_id: string }
  | { name: string; email: string; note?: string | null; tags?: string[]; links?: OutboundContactLink[]; relation?: string | null };

export interface AddContactResult {
  contact_id: string;
  kind: IdentityKind;
  /** The consent row, when the contact is an identity. Absent for a person. */
  consent?: ContactConsentRecord;
  /** The saved person, when the contact is one. Absent for a bare identity. */
  person?: PersonView;
}

/**
 * Save a contact. One entry point for both surfaces and both shapes, so the decision of what a
 * contact IS lives here rather than once in the route and once in the MCP tool.
 */
export async function addContact(
  storage: Storage, config: AimeatConfig, ownerGhii: string, input: AddContactInput,
): Promise<AddContactResult> {
  if ('email' in input) return addPersonContact(storage, ownerGhii, input);
  return addIdentityContact(storage, config, ownerGhii, input.contact_id);
}

/** Save an identity (GHII/GAII/GEAI) to the address book (state accepted, origin 'saved'). */
async function addIdentityContact(
  storage: Storage, config: AimeatConfig, ownerGhii: string, rawContactId: string,
): Promise<AddContactResult> {
  // Whose address book it is, read before anything is looked up for it, as addPersonContact reads it. The
  // write below asks for it again, and refuses when there is no such account.
  const account = await accountMark(storage, ownerGhii);
  const contactId = normalizeContactId(rawContactId, config.nodeId);
  if (identityKind(contactId) === 'mail') {
    throw new ContactsError(400, 'INVALID_INPUT', 'A saved person is added with a name and an email, not by id');
  }
  if (contactId === ownerGhii) throw new ContactsError(400, 'INVALID_INPUT', 'You cannot add yourself as a contact');
  // Who the name is now. Erased before the write below, the next holder of the name is not accepted.
  const theirs = await accountMark(storage, contactId);
  const existing = await storage.getContact(ownerGhii, contactId);
  if (existing?.state === 'blocked') throw new ContactsError(409, 'BLOCKED', 'That contact is blocked — unblock them in Messages first');
  // Shape first, existence second. The most common wrong input here is an email address, and the
  // useful answer to it is not "no such owner" but "that is a person, save them as one".
  if (!existing && !isIdentityShaped(contactId)) {
    throw new ContactsError(400, 'INVALID_INPUT', isValidEmail(contactId)
      ? `"${contactId}" is an email address — save them as a person with a name and an email instead`
      : `"${contactId}" is not an AIMEAT identity (expected owner@node, agent#owner@node, or eco:app#owner@node)`);
  }
  // The target exists when it is a LOCAL identity of any kind, one the gate already knows too: a saved
  // name whose account was erased would let the next holder of the name through.
  if (await localIdentityExists(storage, config, contactId) === false || await agentAddressHidden(storage, config, contactId, { principal: ownerGhii })) {
    const kind = identityKind(contactId);
    const what = kind === 'gaii' ? 'agent' : kind === 'geai' ? 'app' : 'owner';
    throw new ContactsError(404, kind === 'ghii' ? 'OWNER_NOT_FOUND' : 'CONTACT_NOT_FOUND', existing
      ? `"${contactId}" no longer exists on this server, so it was not saved`
      : `No ${what} "${contactId}" on this server — check the id, or add them as a person with a name and an email`);
  }
  const settled = await storage.settleContactState(ownerGhii, contactId, 'accepted', undefined, 'saved',
    account === null ? holdOn<'accepted' | 'pending'>([ownerGhii], async () => null)
      : whileAccountsStand(storage, [{ identity: ownerGhii, mark: account }, { identity: contactId, mark: theirs }]));
  // A block made since the read above is the answer, whether or not the account still stands.
  const contact = settled ?? await storage.getContact(ownerGhii, contactId);
  if (contact?.state === 'blocked') throw new ContactsError(409, 'BLOCKED', 'That contact is blocked — unblock them in Messages first');
  if (!settled && await isSameAccount(storage, ownerGhii, account)) {
    throw new ContactsError(404, 'CONTACT_NOT_FOUND', `"${contactId}" is no longer on this server, so it was not saved`);
  }
  if (!settled) return asContactsError(accountGone());
  emitChange('messages', ownerGhii);
  return { contact_id: contactId, kind: identityKind(contactId), consent: settled };
}

/** A refusal of the outbound mail, thrown as this service's own error; anything else as it is. */
function asContactsError(e: unknown): never {
  if (e instanceof OutboundError) throw new ContactsError(e.statusCode, e.code, e.message);
  throw e;
}

/** Save a PERSON: someone the owner knows, who may or may not have an identity on this node. */
async function addPersonContact(
  storage: Storage, ownerGhii: string,
  input: { name: string; email: string; note?: string | null; tags?: string[]; links?: OutboundContactLink[]; relation?: string | null },
): Promise<AddContactResult> {
  // Whose address book it is, read before anything is looked up for it: a person is never saved in the
  // book of an account erased meanwhile (outbound/sender-account.ts).
  const account = await requireSenderAccount(storage, ownerGhii).catch(asContactsError);
  // REFUSE BEFORE YOU WRITE. Whoever this address turns out to belong to has to be decided before
  // a row exists, or a blocked person is written down and then refused — which is the shape of
  // three defects this project has already paid for. The resolution costs one indexed lookup that
  // ensureContact will repeat; that is the price of the check happening in the right order.
  const clean = (input.email || '').trim().toLowerCase();
  if (isValidEmail(clean)) {
    // The saved record says whether this address has an account here, which is the lookup's answer,
    // so a save by email counts against the same allowance, before the address is read.
    countAddressLookup(ownerGhii);
    const identity = await storage.getGHIIByEmailHash(inviteEmailHash(clean));
    const resolved = identity?.emailVerifiedAt ? identity.ghii : null;
    if (resolved === ownerGhii) {
      throw new ContactsError(400, 'INVALID_INPUT', 'That address is your own account');
    }
    if (resolved) {
      const consent = await storage.getContact(ownerGhii, resolved);
      if (consent?.state === 'blocked') {
        throw new ContactsError(409, 'BLOCKED', 'That address belongs to someone you have blocked — unblock them in Messages first');
      }
    }
  }

  const person = await ensureContact(storage, ownerGhii, {
    name: input.name, email: input.email, tags: input.tags, notes: input.note ?? null,
    links: input.links, relation: input.relation ?? null,
  }, account).catch(asContactsError);
  emitChange('messages', ownerGhii);
  return {
    contact_id: person.ghii ?? mailContactId(person.id),
    kind: person.ghii ? identityKind(person.ghii) : 'mail',
    person: personView(person),
  };
}

/**
 * Update what the owner knows about a person. Reached by the person's contact id, whether that is
 * a `mail:` id or the identity they have since been linked to.
 */
export async function updatePersonContact(
  storage: Storage, ownerGhii: string, contactId: string,
  patch: { name?: string; note?: string | null; tags?: string[]; links?: OutboundContactLink[]; relation?: string | null },
): Promise<PersonView> {
  const person = await findPersonRecord(storage, ownerGhii, contactId);
  if (!person) throw new ContactsError(404, 'NOT_FOUND', 'No saved person behind that contact');
  const updated = await updateContactCard(storage, person, {
    name: patch.name, notes: patch.note, tags: patch.tags, links: patch.links, relation: patch.relation,
  }).catch(asContactsError);
  emitChange('messages', ownerGhii);
  return personView(updated);
}

/** The contact record behind an address-book id, by `mail:` id or by the identity it is linked to. */
async function findPersonRecord(storage: Storage, ownerGhii: string, contactId: string): Promise<OutboundContactRecord | null> {
  const recordId = mailRecordId(contactId);
  if (recordId) {
    const rec = await storage.getOutboundContact(recordId);
    // Absent and not-yours answer identically, exactly as requireOwnContact does.
    return rec && rec.ownerGhii === ownerGhii ? rec : null;
  }
  const all = await storage.listOutboundContacts({ ownerGhii, limit: MAX_PERSON_ROWS });
  return all.find(p => p.ghii === contactId) ?? null;
}

/**
 * Remove a contact from the address book.
 *
 * For an identity this never resets the DM first-contact gate: a row with message history flips
 * back to origin 'message' (the gate state survives); a pure saved row with no history is deleted.
 * Blocked rows are managed in Messages. For a person, the contact record goes; the append-only
 * send log does not, which is the same bargain DELETE /v1/outbound/contacts/:id already makes —
 * what left the node stays answerable after the address book forgets the address. An unsubscribe and
 * a bounce stop stay too, by the hash of the address (outbound-service.ts removeOutboundContact).
 */
export async function removeContact(
  storage: Storage, ownerGhii: string, contactId: string,
): Promise<void> {
  // Whose address book it is and who the contact is, for the row that is written back below.
  const parties = [ownerGhii, contactId];
  const stood = await Promise.all(parties.map(async identity => ({ identity, mark: await accountMark(storage, identity) })));
  const person = await findPersonRecord(storage, ownerGhii, contactId);
  const consent = await storage.getContact(ownerGhii, contactId);
  // A blocked contact is refused before anything is removed: the card of a linked person and the
  // app handles go only when the whole removal is allowed (secaudit 2026-10-31 inv-15).
  if (consent?.state === 'blocked') throw new ContactsError(409, 'BLOCKED', 'Blocked contacts are managed in Messages');
  // Whether the conversation has history decides between keeping the gate state and deleting the
  // row, so it is read BEFORE anything is removed, and a failed read stops the removal: an error
  // here is not an empty conversation.
  const hasHistory = consent
    ? (await storage.listConversation(ownerGhii, conversationIdFor(ownerGhii, contactId), { page: 1, perPage: 1 })).messages.length > 0
    : false;

  if (person) {
    await removeOutboundContact(storage, person);
    // A handle outlives nothing it was minted for. An app holding one for someone the owner has
    // just removed must not still be able to write to them for the rest of the window.
    revokeContactHandles(ownerGhii, contactId);
    // A linked person may ALSO have a consent row (they messaged the owner). Dropping the card
    // must not drop the messaging relationship, so the identity half falls through below.
    if (!consent) {
      emitChange('messages', ownerGhii);
      return;
    }
  } else if (!consent) {
    throw new ContactsError(404, 'NOT_FOUND', 'No such contact');
  }

  if (consent) {
    if (hasHistory) {
      // A blocked contact was refused above; one blocked since then keeps its block.
      await storage.settleContactState(ownerGhii, contactId, consent.state as 'accepted' | 'pending', undefined, 'message', whileAccountsStand(storage, stood));
    } else {
      await storage.deleteContact(ownerGhii, contactId);
    }
  }
  emitChange('messages', ownerGhii);
}

/**
 * Send to an address-book contact, through the door that already exists.
 *
 * This is the outbound door with a contact id in front of it, not a second way out: opt-out,
 * suppression, the rolling daily ceiling and the append-only send log all apply unchanged, and the
 * channel is chosen the same way (an AIMEAT inbox when the person has an identity here, email
 * otherwise). What it adds is the ONLY thing missing — translating an address-book id into the
 * contact record the door is keyed on.
 *
 * A contact with no record behind it cannot be reached this way, and says so. Those are identities
 * the owner saved or messaged; writing to one is a direct message, which is a different door with
 * its own consent gate, and quietly routing there would make one permission mean two things.
 */
export async function sendToContact(
  config: AimeatConfig, storage: Storage, ownerGhii: string, contactId: string,
  message: { subject: string; body: string; kind: 'transactional' | 'marketing' },
): Promise<{ channel: string; status: string; message_id: string }> {
  const person = await findPersonRecord(storage, ownerGhii, contactId);
  if (!person) {
    throw new ContactsError(422, 'NOT_REACHABLE',
      'That contact has no saved address — only a person saved with an email can be written to this way');
  }
  if (!message.subject.trim() || !message.body.trim()) {
    throw new ContactsError(400, 'INVALID_INPUT', 'Both "subject" and "body" are required');
  }
  try {
    const result = await sendOutbound(config, storage, ownerGhii, {
      contactId: person.id, kind: message.kind, subject: message.subject, body: message.body,
    });
    return { channel: result.channel, status: result.status, message_id: result.log.id };
  } catch (e) {
    if (e instanceof OutboundError) {
      // The app never learns the address, so a failed send names the logged row and nothing more.
      throw new ContactsError(e.statusCode, e.code,
        e.code === 'SEND_FAILED' ? 'Not sent: nothing reached the recipient. The attempt is in the owner\'s send log.' : e.message,
        e.details ? { message_id: e.details.message_id, status: e.details.status, channel: e.details.channel } : undefined);
    }
    throw e;
  }
}

export type ResolveEmailResult =
  | { found: true; ghii: string; owner: string; display_name: string | null }
  | { found: false; can_invite: boolean };

/**
 * Count one address lookup against the asker's account, or refuse with 429 RATE_LIMITED before
 * anything is read (services/email/lookup-limit.ts). Every door that tells whether an address has an
 * account here reaches it through this file, so the limit holds whoever asks and however.
 */
function countAddressLookup(asker: string): void {
  const turn = takeEmailLookup(asker);
  if (!turn.ok) throw new ContactsError(429, turn.code, turn.message, { retry_after_sec: turn.retryAfterSec });
}

/** EXACT-match email → local owner (privacy-preserving hash equality; no enumeration). Not found
 *  → can_invite signals whether an email invitation could be sent. Throws ContactsError on a bad email,
 *  and on the asker's account having used its lookups (`asker` is any principal of that account). */
export async function resolveContactEmail(storage: Storage, asker: string, email: string): Promise<ResolveEmailResult> {
  const clean = (email || '').trim().toLowerCase();
  if (!clean || !isValidEmail(clean)) throw new ContactsError(400, 'INVALID_INPUT', 'A valid "email" is required');
  countAddressLookup(asker);
  const rec = await storage.getGHIIByEmailHash(inviteEmailHash(clean));
  if (rec) return { found: true, ghii: rec.ghii, owner: localAccountName(rec.ghii), display_name: rec.displayName ?? null };
  return { found: false, can_invite: !!nodeContext().email?.enabled };
}

/**
 * Link every saved person carrying this address to the identity that has just PROVEN it.
 *
 * Called from the three places a verified email binding is established, and from nowhere else:
 * routes/ghii/web-verify.ts (the code is confirmed), routes/ghii/recovery.ts (recovery proves the
 * address) and services/owner/provisioning.ts (an account created with an already-proven one).
 *
 * The merge is ADDITIVE and one-way. Nothing the owner wrote is discarded — the projection keeps
 * showing their own name beside the profile name — and nothing about consent moves: if the owner
 * had blocked that identity, it stays blocked, because a stranger registering an address must not
 * be able to talk their way past a block by owning the mailbox.
 *
 * Best-effort by design: this runs on a path a person is waiting on, and a contact that fails to
 * link is a cosmetic loss, while a verification that fails to complete is an account nobody can
 * get into. Callers log and continue.
 *
 * @param madeAt when the account that proved the address was made (its profile's createdAt), as the
 *   caller read it before the binding. Without it the account is read here.
 */
export async function promoteContactsForVerifiedEmail(
  storage: Storage, emailHash: string, ghii: string, madeAt?: string,
): Promise<number> {
  if (!emailHash || !ghii) return 0;
  const mark = madeAt ?? await accountMark(storage, ghii);
  const pending = await storage.findUnresolvedOutboundContactsByEmailHash(emailHash);
  let linked = 0;
  for (const rec of pending) {
    // The owner's own address book never holds the owner: they reach everything anyway, and a
    // self-row would show up in every picker as somebody to grant access to.
    if (rec.ownerGhii === ghii) continue;
    // Only the link is written: an unsubscribe made after the read above stays (F-b298e16a4a). And only while
    // the account that proved the address stands: a link kept after its erasure names the next holder of the name.
    await storage.linkOutboundContact(rec.id, ghii, new Date().toISOString(), whileAccountsStand<string>(storage, [{ identity: ghii, mark }]));
    linked++;
    emitChange('messages', rec.ownerGhii);
  }
  if (linked > 0) logger.info('Contacts promoted to a verified identity', { ghii, linked });
  return linked;
}

export type ResolveOwnerByEmailResult =
  | { ok: true; ownerName: string; ghii: string }
  | { ok: false; code: 'INVALID_EMAIL' | 'NO_ACCOUNT' | 'AMBIGUOUS'; message: string };

/**
 * Resolve an account's VERIFIED email → its local owner handle, case-insensitively (same
 * privacy-preserving hash as resolveContactEmail, gated to `emailVerifiedAt`). Used where a user may
 * name their account by email instead of handle (e.g. the connector's device-auth `--owner`). The
 * email only SELECTS the target account; it is never an authentication factor.
 *
 * Enforcement is layered: a partial-unique index on `emailHash` makes >1 verified match impossible at
 * the DB, but we still read the full set and ASSERT it (log + AMBIGUOUS) rather than silently pick one,
 * so any drift is surfaced loudly. Unverified email bindings never resolve.
 */
export async function resolveOwnerByVerifiedEmail(storage: Storage, email: string): Promise<ResolveOwnerByEmailResult> {
  const clean = (email || '').trim().toLowerCase();
  if (!clean || !isValidEmail(clean)) {
    return { ok: false, code: 'INVALID_EMAIL', message: `"${email}" is not a valid email address.` };
  }
  const verified = (await storage.getGHIIsByEmailHash(inviteEmailHash(clean))).filter(m => !!m.emailVerifiedAt);
  if (verified.length === 0) {
    return { ok: false, code: 'NO_ACCOUNT', message: 'No account on this server has that email as a verified address.' };
  }
  if (verified.length > 1) {
    // Should be impossible under the one-verified-email-per-account-per-node invariant (DB-enforced).
    logger.error('Email→owner resolution is ambiguous: >1 account shares a verified email hash', {
      matches: verified.map(m => m.ghii),
    });
    return { ok: false, code: 'AMBIGUOUS', message: 'That email maps to more than one account — contact the operator.' };
  }
  const rec = verified[0];
  return { ok: true, ownerName: rec.ownerName ?? localAccountName(rec.ghii), ghii: rec.ghii };
}
