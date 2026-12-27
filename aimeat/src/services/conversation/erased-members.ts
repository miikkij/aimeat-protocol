/**
 * @file src/services/conversation/erased-members.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A once-per-node boot step for the group threads that name an account erased before
 *   2026-12-22 (security review portion 32, F-6630317ae2).
 *
 *   WHY. Since that day an account erasure takes the account and its agents out of the members and the
 *   invitations of every group thread (storage/erased-account-records.ts threadWithoutAccount). Before
 *   it only the manager field took the pseudonym, and `name@<node>` stayed in the two lists. An account
 *   name is released for reuse, so the next account of the name was a member at once.
 *
 *   POSITIVE EVIDENCE ONLY (.claude/rules/backend.md):
 *   - Cleared: a member or an invitee of this node whose account does not exist now, and a pseudonym
 *     (`erased:`). The manager passes on as when a member leaves (utils/conversation-members.ts).
 *   - Cleared too: an accepted contact whose account does not exist now, or was registered after the
 *     acceptance was last written. The next message of that name asks again, as from anybody new.
 *   - Asked: a member whose account exists now, in a thread where somebody of that name wrote BEFORE
 *     the account was registered: an earlier holder was the member. The manager may have added the new
 *     account since, so nothing changes, and one incident on the Security page lists each case, with
 *     'delete' (take the account out of that group) or 'keep'.
 *   - Left: everybody else. A member registered after the thread was opened, with no earlier message
 *     under the name, looks like any person who was added later.
 *
 *   WHEN. Once, recorded under `system@<nodeId>` (services/once-only-step.ts), awaited before the node
 *   serves (server-bootstrap/once-only-keep-steps.ts). A failed run leaves no record, so the next start
 *   tries again. The incident names a thread by its id, never by its subject.
 * @structure ERASED_GROUP_MEMBERS_KEY · ERASED_GROUP_MEMBERS_INCIDENT_TYPE ·
 *   clearErasedGroupMembersOnce() · removeReusedMember()
 * @usage await clearErasedGroupMembersOnce(storage, config);   // server-bootstrap/once-only-keep-steps.ts
 * @version-history
 *   v1.1.0 — 2026-12-26 — It may run while the node serves: a contact is deleted only as it was read, and a
 *     name found free is asked again each time (security review portion 77).
 *   2026-12-26 — The step does not finish when its incident could not be written (security review portion 59).
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 32).
 */
import type { AimeatConfig } from '../../config.js';
import type { ContactConsentRecord, ConversationRecord, Storage } from '../../storage/interface.js';
import { ERASED_PARTY_PREFIX } from '../../storage/erased-party.js';
import { localAccountOf, validateOwnerName } from '../../utils/gaii.js';
import { withoutMembers } from '../../utils/conversation-members.js';
import { deliveryTargetFor } from '../../utils/messaging.js';
import { logger } from '../../utils/logger.js';
import { claimOnceOnlyStep } from '../once-only-step.js';
import { CAS_ATTEMPTS } from '../record-cas.js';
import { recordRequiredIncident, type IncidentEntry } from '../security-incident.js';

/** The record under `system@<nodeId>` that says this node has run the step. */
export const ERASED_GROUP_MEMBERS_KEY = 'migrations.secaudit2026dec22.erased-group-members';

/** The incident's type, which services/incident-acts/decisions.ts dispatches on. */
export const ERASED_GROUP_MEMBERS_INCIDENT_TYPE = 'erased_group_members';

/** Threads read in one page. */
const PAGE = 200;

/** The account name of this node an entry names, or null for another node's or a reserved name. */
function accountIn(identity: string, nodeId: string): string | null {
  const name = identity.endsWith(`@${nodeId}`) ? localAccountOf(identity) : null;
  return name && validateOwnerName(name) === null ? name : null;
}

/**
 * Did somebody of `account` write in this thread before `registered`? Read from the oldest messages of
 * the other members' mailboxes, one after another: a member who joined later or was erased too holds
 * no early copy. Copies are written in time order, so the last page holds the first ones.
 */
async function wroteBefore(storage: Storage, thread: ConversationRecord, account: string, registered: number): Promise<boolean> {
  const mailboxes = new Set([thread.createdBy, ...thread.participants].map(deliveryTargetFor)
    .filter(m => m !== account && !m.startsWith(ERASED_PARTY_PREFIX)));
  for (const mailbox of mailboxes) {
    const { total } = await storage.listConversation(mailbox, thread.id, { page: 1, perPage: 1 });
    for (let page = Math.ceil(total / PAGE); page > 0; page--) {
      const early = (await storage.listConversation(mailbox, thread.id, { page, perPage: PAGE })).messages
        .filter(m => Date.parse(m.createdAt) < registered);
      if (early.some(m => deliveryTargetFor(m.senderGhii) === account)) return true;
      if (early.length === 0) break;
    }
  }
  return false;
}

/**
 * Delete one listed acceptance when it is older than the account that has the name, and only as it was read:
 * one written meanwhile is read again and judged again. Throws when it changed at every try.
 */
async function clearIfOlder(storage: Storage, listed: ContactConsentRecord, registeredAt: () => Promise<number | null>): Promise<boolean> {
  let contact: ContactConsentRecord | null = listed;
  for (let tries = 0; tries < CAS_ATTEMPTS; tries++) {
    const registered = await registeredAt();
    if (contact?.state !== 'accepted' || (registered !== null && !(Date.parse(contact.updatedAt) < registered))) return false;
    if (await storage.deleteContact(listed.ownerGhii, listed.contactId, contact)) return true;
    contact = await storage.getContact(listed.ownerGhii, listed.contactId);
  }
  throw new Error('an accepted contact changed at every try; try again');
}

/**
 * Remove every acceptance given to an account of this node that does not exist, or last written before
 * the account that has the name now was registered: it was given to the earlier holder. A waiting
 * request and a block stay (storage/providers, eraseAcceptances).
 */
async function clearOlderAcceptances(
  storage: Storage, nodeId: string, accountOf: (name: string) => Promise<number | null>,
): Promise<number> {
  let removed = 0;
  for (let after: { ownerGhii: string; contactId: string } | undefined; ;) {
    const contacts = await storage.listAcceptedContacts({ after, limit: PAGE });
    for (const c of contacts) {
      const name = accountIn(c.contactId, nodeId);
      if (name && await clearIfOlder(storage, c, () => accountOf(name))) removed++;
    }
    if (contacts.length < PAGE) return removed;
    after = contacts[contacts.length - 1];
  }
}

/**
 * Clear the members whose account is gone, and name the members whose name was taken again.
 * @returns what it did, or null on a node that ran the step before
 */
export async function clearErasedGroupMembersOnce(
  storage: Storage, config: Pick<AimeatConfig, 'nodeId'>,
): Promise<{ cleared: number; asked: number; contacts: number } | null> {
  const claim = await claimOnceOnlyStep(storage, `system@${config.nodeId}`, ERASED_GROUP_MEMBERS_KEY);
  if (!claim) return null;
  try {
    const registeredAt = new Map<string, number>();
    // Only a found account is remembered: a free name may be registered while this runs.
    const accountOf = async (name: string): Promise<number | null> => {
      const known = registeredAt.get(name);
      if (known !== undefined) return known;
      const owner = await storage.getOwner(name);
      if (!owner) return null;
      const registered = Date.parse(owner.createdAt ?? '');
      registeredAt.set(name, registered);
      return registered;
    };
    const contacts = await clearOlderAcceptances(storage, config.nodeId, accountOf);
    let cleared = 0;
    const entries: IncidentEntry[] = [];
    for (let after = ''; ;) {
      const threads = await storage.listConversationRecords({ after, limit: PAGE });
      for (const t of threads) {
        if (!Array.isArray(t.participants)) continue; // not a list this step can read: left as it is
        const names = new Set([...t.participants, ...(t.invited ?? [])].map(i => accountIn(i, config.nodeId)).filter((n): n is string => !!n));
        const gone = new Set<string>();
        for (const name of names) {
          const registered = await accountOf(name);
          if (registered === null) { gone.add(name); continue; }
          // An account as old as the thread was its member itself; a role's thread sets its own members.
          if (!(registered >= Date.parse(t.createdAt)) || t.alias) continue;
          const ghii = `${name}@${config.nodeId}`;
          if (await wroteBefore(storage, t, ghii, registered)) entries.push(entryOf(t.id, name, ghii, registered));
        }
        const goes = (i: string) => i.startsWith(ERASED_PARTY_PREFIX) || gone.has(accountIn(i, config.nodeId) ?? '');
        const noManager = !t.alias && t.createdBy.startsWith(ERASED_PARTY_PREFIX) && t.participants.some(p => !goes(p));
        if (!noManager && ![...t.participants, ...(t.invited ?? [])].some(goes)) continue;
        await storage.changeConversation(t.id, c => {
          const left = withoutMembers(c, goes);
          return { participants: left.participants, invited: left.invited, ...(c.alias ? {} : { createdBy: left.createdBy }) };
        });
        cleared++;
      }
      if (threads.length < PAGE) break;
      after = threads[threads.length - 1].id;
    }
    if (entries.length) await askOperator(storage, config, entries);
    if (cleared) logger.info(`${cleared} group thread(s) no longer name an erased account`);
    if (contacts) logger.info(`${contacts} contact(s) accepted for an account that is erased were removed`);
    await claim.finish({ at: new Date().toISOString(), cleared, asked: entries.length, contacts });
    return { cleared, asked: entries.length, contacts };
  } catch (err) {
    await claim.release();
    throw err;
  }
}

/** One member whose name was somebody else's when the thread was written in, as an entry of the incident. */
function entryOf(threadId: string, account: string, ghii: string, registered: number): IncidentEntry {
  const at = new Date(registered).toISOString();
  return {
    id: `${threadId}/${account}`, kind: 'group_member', where: `group ${threadId}`, action: 'delete', status: 'open',
    what: `${ghii} is a member of the group ${threadId}; somebody of that name wrote in it before the account was registered on ${at}`,
    params: { thread: threadId, account, registered: at },
  };
}

async function askOperator(storage: Storage, config: Pick<AimeatConfig, 'nodeId'>, entries: IncidentEntry[]): Promise<void> {
  await recordRequiredIncident(storage, config, {
    type: ERASED_GROUP_MEMBERS_INCIDENT_TYPE,
    code: 'GROUP_MEMBER_NAME_REUSED',
    actorGhii: `system@${config.nodeId}`,
    actorName: 'node',
    source: 'boot',
    detail: `${entries.length} group membership(s) may be an earlier account's of the same name: somebody of that name wrote in the group before the account that has the name now was registered. `
      + 'An account erased before 2026-12-22 stayed in the member lists of its groups. Nothing was changed. '
      + 'Decide each one: "delete" (take the account out of that group) or "keep" (the group\'s manager added this account), '
      + 'on the Security page, or with POST /v1/admin/security/incidents/{id}/resolve { "name": "<entry id>", "resolution": "delete" | "keep" }.',
    params: { count: String(entries.length) },
    entries,
  });
  logger.warn(`${entries.length} group membership(s) may be an earlier account's of the same name; see the Security page`);
}

/** Carry out 'delete' on one entry: the account and its agents leave that group (services/incident-acts/decisions.ts). */
export async function removeReusedMember(storage: Storage, config: AimeatConfig, entry: IncidentEntry): Promise<string> {
  const id = String(entry.params?.thread ?? '');
  const ghii = `${String(entry.params?.account ?? '')}@${config.nodeId}`;
  const is = (i: string) => deliveryTargetFor(i) === ghii;
  let out = false;
  const thread = await storage.changeConversation(id, c => {
    if (![...c.participants, ...(c.invited ?? [])].some(is)) return null;
    out = true;
    const left = withoutMembers(c, is);
    return { participants: left.participants, invited: left.invited, createdBy: left.createdBy };
  });
  if (!thread) return 'the group was gone already';
  return out ? `${ghii} is no longer in the group ${id}` : `${ghii} was not in the group any more`;
}
