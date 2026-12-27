/**
 * @file src/services/refinery-record/definition-ask.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which mail a mail refinery reads, and where it files it, waits for the owner's
 *   one-press answer when an app or an agent that may not decide it changes it (secaudit2026oct26,
 *   refinery/pipeline:loadDefinition:definition-writer-not-bound).
 *
 *   WHY. A refinery definition is the owner's memory record `<prefix>.config` (pipeline.ts
 *   loadDefinition), and the owner's schedule runs it as the owner: it reads the mailbox the record
 *   names and files rows, with the mail's text when `keepText` says so, into the workspace the record
 *   names. Writing the record needs only memory:write (an app grant) or memory:write-as-owner (an
 *   agent), while running a batch needs the four run words (schedule-input.ts REFINERY_RUN_SCOPES).
 *   So a principal that could not read the owner's mail itself pointed the owner's next batch at
 *   another mailbox and into a workspace of its choosing.
 *
 *   WHO IS ASKED ABOUT. A writer without every run word. And an agent that holds them, when the
 *   definition names a mailbox of the owner (or of another agent of the owner) that this agent may not
 *   read itself: reading the owner's mailbox is connections:read-as-owner, a word of its own
 *   (connections/access.ts connectionHoldersOf). The owner in person, the refinery app of the owner,
 *   and an agent that holds the run words and may read the mailbox write at once.
 *
 *   ABOUT WHAT. Where it reads and files (DESTINATION_FIELDS), and which mail it takes and what it
 *   keeps of each message (SELECTION_FIELDS) when that can grow (definition-change.ts), and all of it when
 *   the mailbox changes. The other
 *   fields, and a selection made narrower, are stored at once. The held fields stay as they were and
 *   go into a request of kind `refinery-definition` under the approval standard
 *   (services/permission/approval-standard.ts): the owner gets a notice with Allow and Don't allow that names
 *   what changes, the writer sees the request pending, and hears the answer either way. The applier
 *   (publish-decisions/internal/apply-refinery-definition.ts) writes the asked fields as the owner.
 *
 *   WHOSE NAMES. The question repeats what it says to the one who asked, so a mailbox is named by its
 *   label only when it is the owner's or an agent's of the owner, and an organism only when the owner
 *   is a member. Any other id is shown as it was written.
 * @structure RefineryDefinitionAsk · refineryDefinitionGate · fileRefineryDefinitionAsk
 * @usage
 *   const gate = await refineryDefinitionGate(ctx, writer, key, value);
 *   if (gate) { store gate.value; then await fileRefineryDefinitionAsk(ctx, gate) }
 * @version-history
 *   2026-12-23 — A question about another mailbox names the whole selection: an agent widened it first on a
 *     mailbox of its own, and the way back to the owner's named only the mailbox (change prover of portion 42).
 *     The answer writes that whole selection, so a change made while the question waits is not approved with it.
 *   2026-12-23 — An agent that holds the run words is asked about when it may not read the mailbox;
 *     a search, a start date and kinds that take in more are asked about; the question names the spaces,
 *     and a label or a name only of what is the owner's (security review portion 42, F-c3bf2bbeba,
 *     F-c4688abc44, F-94703fdc57).
 *   2026-10-27 — Initial (secaudit2026oct26).
 */
import { isOwnerInPerson, localAccountName, ownerGhiiOf } from '../../utils/gaii.js';
import { scopeIsCovered } from '../../utils/scope-coverage.js';
import { callerFromAuth } from '../caller-context.js';
import { CONNECTIONS_READ_AS_OWNER_SCOPE, connectionHoldersOf } from '../connections/access.js';
import { fileAsk, requesterOf, publishRequestedBody } from '../publish-requests/ask.js';
import type { PublishRequester, PublishStoreCtx } from '../publish-requests/store.js';
import type { MemoryPublishWriter } from '../memory-gate/publish-gate.js';
import { REFINERY_PREFIX_RE, REFINERY_RUN_SCOPES } from './schedule-input.js';
import { DESTINATION_FIELDS, SELECTION_FIELDS, changedDestination, kindsSummary, shown, widenedSelection } from './definition-change.js';
import { logger } from '../../utils/logger.js';

type Json = Record<string, unknown>;
const asJson = (v: unknown): Json | null => (v && typeof v === 'object' && !Array.isArray(v) ? v as Json : null);

export interface RefineryDefinitionAsk {
  key: string;
  prefix: string;
  ownerName: string;
  /** The record to store now: the write with the asked fields as they were. */
  value: Json;
  /** The asked fields the writer gave, which the approval writes. */
  asked: Json;
  /** Every field the request is about: one that is not in `asked` is taken out of the definition. */
  fields: string[];
  /** The definition before, and as the writer wants it: what the question describes. */
  old: Json | null;
  next: Json;
  requester: PublishRequester;
}

/**
 * May this writer, which holds the run words, decide what the refinery does with this mailbox? Yes
 * unless the mailbox is one of this owner's (or of an agent of theirs) that the writer may not read.
 * An id that names no connection reads nothing, and another account's connection cannot be run.
 */
async function mayReadMailbox(ctx: PublishStoreCtx, writer: MemoryPublishWriter, connectionId: unknown): Promise<boolean> {
  const owner = writer.targetGaii;
  if (writer.principal === owner) return true;
  const conn = typeof connectionId === 'string' && connectionId ? await ctx.storage.getConnection(connectionId) : null;
  if (!conn || conn.principal === writer.principal || ownerGhiiOf(conn.principal) !== owner) return true;
  return connectionHoldersOf(writer.principal, owner, writer.scopes, 'read').includes(conn.principal);
}

/** Whether the write takes the refinery to another mailbox than the stored definition has. */
const isOtherMailbox = (old: Json | null, next: Json): boolean => old?.connectionId !== next.connectionId;

/**
 * Does this write change what the owner's refinery reads or where it files, by a writer that may not
 * decide it? Null when the write goes ahead as it is. `value` is the whole record the write stores.
 */
export async function refineryDefinitionGate(
  ctx: PublishStoreCtx, writer: MemoryPublishWriter, key: string, value: unknown,
): Promise<RefineryDefinitionAsk | null> {
  const m = /^(.+)\.config$/.exec(key);
  if (!m || !REFINERY_PREFIX_RE.test(m[1])) return null;
  const next = asJson(value);
  if (!next) return null;
  // Only the owner's own namespace: an owner-run batch reads the definition there and nowhere else.
  if (writer.targetGaii !== ownerGhiiOf(writer.targetGaii) || writer.targetGaii.startsWith('eco:')) return null;
  if (isOwnerInPerson({ roles: writer.roles, federated: writer.federated })) return null;
  const old = asJson((await ctx.storage.getMemory(writer.targetGaii, key))?.value);
  // A record of the definition's shape, before or after: a `.config` of something else is not asked about.
  if (!('connectionId' in next) && !(old && 'connectionId' in old)) return null;
  const moved = changedDestination(old, next).length > 0;
  const widened = widenedSelection(old, next);
  if (!moved && !widened.length) return null;
  if (REFINERY_RUN_SCOPES.every((s) => scopeIsCovered([...writer.scopes], s)) && await mayReadMailbox(ctx, writer, next.connectionId)) return null;

  // For another mailbox the question names the whole selection, so the answer decides the whole selection: a
  // field left out of the request would be read from the record at that time, which the writer can still change.
  const fields: string[] = [...(moved ? DESTINATION_FIELDS : []), ...(isOtherMailbox(old, next) ? SELECTION_FIELDS : widened)];
  const kept: Json = { ...next };
  const asked: Json = {};
  for (const f of fields) {
    if (f in next) asked[f] = next[f];
    if (old && f in old) kept[f] = old[f]; else delete kept[f];
  }
  const ownerName = localAccountName(ownerGhiiOf(writer.targetGaii));
  const caller = callerFromAuth({
    sub: writer.principal, owner: ownerName, roles: [...writer.roles], scopes: [...writer.scopes],
    ...(writer.federated !== undefined ? { federated: writer.federated } : {}),
  }, ctx.config.nodeId, ctx.storage);
  return { key, prefix: m[1], ownerName, value: kept, asked, fields, old, next, requester: requesterOf(ctx, caller, writer.app) };
}

/** What the person reads in the question: the account's label, the organism's name, the spaces and the selection. */
async function describe(ctx: PublishStoreCtx, ask: RefineryDefinitionAsk, otherMailbox: boolean): Promise<{
  mailbox: string; workspace: string; spaces: string; query: string; since: string; kinds: string; keepText: boolean;
}> {
  const { old, next } = ask;
  const id = (f: string): string => (typeof next[f] === 'string' ? shown(next[f]) : '');
  const conn = typeof next.connectionId === 'string' ? await ctx.storage.getConnection(next.connectionId) : null;
  const known = !!conn && localAccountName(ownerGhiiOf(conn.principal)) === ask.ownerName;
  const member = typeof next.organismId === 'string' ? await ctx.storage.getMembership(next.organismId, ask.ownerName) : null;
  const org = member?.status === 'active' ? await ctx.storage.getOrganism(member.organismId) : null;
  const [place, ws] = [org ? shown(org.name) : id('organismId'), id('workspaceId')];
  const spaces = asJson(next.spaces) ?? {};
  const mailbox = (known && conn?.accountLabel) || id('connectionId') || 'the one it had';
  return {
    mailbox: old && old.provider !== next.provider && id('provider') ? `${mailbox} (${id('provider')})` : mailbox,
    workspace: [place, ws].filter(Boolean).join(' / ') || 'the one it had',
    // The names a definition without them uses (pipeline.ts loadDefinition).
    spaces: `${shown(spaces.items ?? 'viesti', 60)}, ${shown(spaces.events ?? 'tapahtuma', 60)}`,
    query: shown(next.query, 200),
    since: shown(next.since, 40) || '-',
    // For another mailbox every kind is new: the owner agreed to none of them for it.
    kinds: kindsSummary(otherMailbox ? null : old, next),
    keepText: next.keepText === true,
  };
}

/** File the owner's question, after the rest of the record was stored. Never throws. */
export async function fileRefineryDefinitionAsk(
  ctx: PublishStoreCtx, ask: RefineryDefinitionAsk,
): Promise<{ publishRequest: ReturnType<typeof publishRequestedBody> } | { warning: { code: 'PUBLISH_NOT_ASKED'; message: string } }> {
  try {
    // The way to another mailbox names the whole selection, also when this write changes nothing in it: the
    // writer may have widened it before, on a mailbox of its own, which asks nobody.
    const otherMailbox = isOtherMailbox(ask.old, ask.next);
    const d = await describe(ctx, ask, otherMailbox);
    const { mailbox, workspace } = d;
    const text = d.keepText;
    // The workspace alone has the short question; anything else is named as well.
    const more = otherMailbox || ask.fields.some((f) => ['query', 'since', 'classes'].includes(f))
      || changedDestination(ask.old, ask.next).some((f) => f === 'spaces' || f === 'provider');
    const selection = `. It takes ${d.query ? `the messages that the search ${d.query} finds` : 'all messages'} from ${d.since} on, sorts them into these kinds, with the details each one keeps: ${d.kinds}, and writes to the spaces ${d.spaces}`;
    const filed = await fileAsk(ctx, ask.ownerName, ask.requester, {
      kind: 'refinery-definition',
      target: { key: ask.key, owner: ask.ownerName, fields: JSON.stringify({ ...ask.asked, $fields: ask.fields, $mailbox: ask.next.connectionId ?? null }) },
      title: `${more ? 'which mail the mail refinery' : 'where the mail refinery'} ${ask.prefix} reads and ${more ? 'where it files it' : 'files mail'}`,
      name: ask.prefix,
      change: { field: 'destination', from: null, to: { mailbox, workspace, keepText: text, ...(more ? { spaces: d.spaces, query: d.query, since: d.since, kinds: d.kinds } : {}) } },
      approval: {
        approver: 'owner',
        asks: `let the mail refinery ${ask.prefix} read the mailbox ${mailbox} and file it in ${workspace}${text ? ', keeping the full text of each message' : ''}${more ? selection : ''}`,
        why: 'The refinery reads your mail on your schedule and files it there. It was changed by an app or an agent that may not run the refinery itself, or may not read this mailbox, so you confirm it first; until then the refinery keeps what it had.',
        // An agent of the owner approves only while it may run the refinery and read the owner's mailbox.
        approve_scope: 'connections:read-through',
        approve_scopes: ['connections:read-through', CONNECTIONS_READ_AS_OWNER_SCOPE],
        i18n: {
          key: `approval_refinery_definition${more ? (d.query ? '_selection' : '_all') : ''}${text ? '_text' : ''}`,
          vars: { refinery: ask.prefix, mailbox, workspace, ...(more ? { spaces: d.spaces, query: d.query, since: d.since, kinds: d.kinds } : {}) },
        },
      },
    });
    if (filed.ok) return { publishRequest: publishRequestedBody(ctx, filed) };
    return { warning: { code: 'PUBLISH_NOT_ASKED', message: `The rest was saved, and the refinery keeps which mail it reads and where it files it: ${filed.message}` } };
  } catch (err) {
    logger.warn('refinery definition ask: the question could not be filed', { key: ask.key, error: String(err) });
    return { warning: { code: 'PUBLISH_NOT_ASKED', message: 'The rest was saved, and the refinery keeps which mail it reads and where it files it. The owner could not be asked; try again in a moment.' } };
  }
}
