/**
 * @file src/services/publish-requests/store.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The publish request as a record: where it lives, how it is filed in front of the
 *   owner, and how it is settled and told to the one who asked (plan doc-mvcn6c7e4e5q, V4.3). The
 *   pattern is the package install request's (services/packages/install/internal/package-install-request-store.ts).
 *
 *   ONE RECORD PER REQUEST, `publish.requests.<id>`, in the account's service namespace (records.ts): the
 *   decision endpoint reads who answers, the target and the change out of the record and carries it out,
 *   so nothing but this service writes one, the account's owner included. No new table.
 *
 *   FILED = ONE RECORD, ONE OPEN ITEM, ONE NOTIFICATION. The notification carries Approve and Decline
 *   as `api` actions on the decision door, which the bell and the Notifications page run with the
 *   owner's own session. A second ask for the same change by the same principal returns the standing
 *   request instead of a second line on the owner's list.
 *
 *   HOW IT GOES STALE. A request is decidable for seven days (policy.ts); an expired one is settled
 *   `expired` by the next filing, the next decision or the next read. The record lives thirty days
 *   from its creation (the memory TTL), so the one who asked can read the outcome, and then it is
 *   gone. At most twenty wait at once per owner from the owner's own principals, and twenty more from
 *   other accounts', counted apart.
 *
 *   SETTLED = STATE, ITEM CLOSED, REQUESTER TOLD. An agent that asked gets a turn on the Agent v2
 *   road with the request id as its context. When one of the owner's agents decided rather than the
 *   owner, the owner is told: a person must see when their AI acted for them.
 * @structure PUBLISH_REQUEST_PREFIX · PublishKind · PublishRequest · PublishRequester ·
 *   readPublishRequest · listPublishRequests · effectiveState · summarizePublishRequest ·
 *   filePublishRequest · settlePublishRequest · settleRequestsForBinnedRecord ·
 *   settleRequestsForRemovedTarget · settleRequestsForRemovedAgent · memoryValueDigest ·
 *   requesterName · approveUrl · PublishApplyResult · PublishApplier
 * @usage
 *   const filed = await filePublishRequest({ storage, config }, ownerGhii, draft);
 *   await settlePublishRequest({ storage, config }, ownerGhii, request, 'declined', { by: decider });
 * @version-history
 *   2027-01-02 — A removal that no request waits on takes no lease (settleRequestsForRemovedAgent).
 *   2027-01-02 — inPublishQueue moved to queue.ts, where it orders the processes that share the database too.
 *   2026-12-30 — Every request that binds content carries `revision` in its summary and in its Approve
 *     button; the binding fields and contentMoved moved to revision.ts (security review portion 98).
 *   2026-12-30 — A question about an extension's code carries `revision` in its summary and in its Allow
 *     button, as a grouped request does (revision.ts; security review portion 98, F1).
 *   2026-12-30 — ApprovalAsk.read_first: a question that shows only the start of what it asks is decided
 *     where the whole of it is shown (security review portion 98).
 *   2026-12-30 — approveUrl takes the trailing slashes off in one pass (stripTrailingSlashes; CodeQL #1995).
 *   2026-12-28 — The notice about an organism asked to be `listed` says the directory (Jouni, 2026-12-28).
 *   2026-12-28 — PublishRequest.opens: a cortex request names the boards that become public with it, and other
 *     boards ask the owner again (security review portion 87, C-1; Jouni, 2026-12-28).
 *   2026-12-26 — PublishRequester.app and sameRequester(): two publishers' apps of one file name no longer
 *     share a request (security review portion 76, F-22f28f9f61).
 *   2026-12-23 — settleRequestsForRemovedTarget takes a deleted schedule (schedule/forget.ts; security review portion 40, C7).
 *   2026-12-23 — ApprovalAsk.approve_scopes: a question may name several words (security review portion 40, F-b358c26174).
 *   2026-12-22 — settleRequestsForRemovedAgent: the same settling for a removed agent, which throws, so
 *     the clearing of the agent knows what is left and the next start tries again.
 *   2026-12-22 — settleRequestsForRemovedTarget takes the kinds that give something to one agent, for a
 *     removed agent, and does not write to that agent's address (services/agent/internal/forget-agent-grants.ts).
 *   2026-12-22 — A request record is read and written through records.ts, in the account's service
 *     namespace: the owner could rewrite who answers it and what is approved (security review portion
 *     31, LEAD-publish-request-record). publishRequestKey is gone; PUBLISH_REQUEST_PREFIX is re-exported.
 *   2026-12-14 — The twenty waiting requests are counted apart for the account's own principals (the
 *     person, their agents and apps) and for other accounts', so another account's questions can no
 *     longer fill every slot and stop the owner's own agents from asking for a week (F-21875afb9b).
 *     A grouped `public-update` request's summary carries `revision`, the revision of its item list
 *     (F-d78d3d2e8f).
 *   2026-12-13 — The kind `public-update` (public-update.ts): one grouped request per asking principal for
 *     new content of public items, with its list (`updates`, summarized as `item_count` and `items`),
 *     its own notice (public-update-notice.ts), and its held content removed when it is settled
 *     (public-update-content.ts). putRequest is exported for it.
 *   2026-12-05 — settleRequestsForRemovedTarget takes the kind `workflow-step`: a removed workspace workflow outdates the requests to allow its steps.
 *   2026-11-20 — An agent's publish request notice carries "Allow always, for all my AIs", the link to the
 *     setting that gives publish:public to every AI of the person (services/ai-standing/), when the node
 *     lets that word stand.
 *   2026-11-16 —The publish request notice and the notice of an agent's decision lead to the thing
 *     the request is about (request-link.ts), not to the notifications page.
 *   2026-11-02 — The kind `mcp-capability-use`: another account's capability over a remote MCP server where
 *     each person signs in with their own account runs with the caller's sign-in once the caller's
 *     account allows it (services/mcp-client/capability-consent.ts; secaudit2026nov02d round 13).
 *     PublishKind moved to kinds.ts (800-line limit) and is re-exported here.
 *   2026-11-01 — An ask again that moves a waiting publish request to other content asks the owner again,
 *     as the approval standard does (secaudit2026oct31w2 round 12).
 *   2026-11-01 — The kind `company-page-write`: a writer without company:write may change a company's page
 *     through the file routes once the owner allows it (services/company/company-page-key.ts;
 *     secaudit2026oct31w2 round 11).
 *   2026-10-31 — The kind `living-ai-spend`: a living document whose config a writer without ai:use set
 *     up refreshes itself with the owner's AI once the owner allows it (services/living-pulse-spend.ts;
 *     secaudit2026oct31w2 round 10).
 *   2026-10-30 — The kind `card-adult-confirm`: a credit card payment only the seller's own Stripe
 *     account attests is confirmed by the buyer before it records them as an adult
 *     (commerce/card-adult-ask.ts). An approval may say that only the owner in person allows it
 *     (`in_person`) and name its buttons (`labels`), and an applier is told who pressed approve
 *     (PublishDecidedBy) (secaudit2026oct26 round 8c, commerce-07).
 *   2026-10-31 — The kind `connector-program`: a program a computer holds for an agent, allowed or not
 *     allowed by the owner (services/connector-programs.ts;
 *     wish-koneen-ohjelmaluettelo-nodeen-sallitut-ja-hyv-ksynt-odottava).
 *   2026-10-31 — The kind `portfolio-memory-read`: the owner's welcome page reads their memory when the
 *     owner opens it only once the owner allowed a page a writer without memory:read wrote
 *     (services/portfolio-read-hold.ts; audit H-9).
 *   2026-10-29 — The kind `accountant-grant`: an older accountant grant whose holder the node cannot
 *     place is asked of the client (finance/accountant-grant-ask.ts; secaudit2026oct26 round 8c).
 *   2026-10-29 — The kind `delegation-binding`: an app by another author publishing through a channel
 *     delegation that names its app by file name alone waits for the channel owner
 *     (services/connections/delegation-caller.ts; secaudit2026oct26 round 8c).
 *   2026-10-29 — The kind `goal-model-spend`: AIMEAT's model doing a goal's work on the AI allowance
 *     for an agent without ai:use waits for the owner (services/goals/goals-model-spend.ts; secaudit2026oct26 round 8c).
 *   2026-10-29 — The kind `cortex-holder`: apps that loaded a cortex library load it from its new holder
 *     after their owner allows it (services/cortex-holder-change.ts; secaudit2026oct26 round 8c).
 *   2026-10-29 — The kind `extension-code`: extension code a package brought into an account that may not
 *     install extension code waits for an operator (services/extension-code-hold.ts; secaudit2026oct26 round 8c).
 *   2026-10-27 — The kind `goal-model-read`: AIMEAT's model reading private records an agent without
 *     memory:read-as-owner named in a goal waits for the owner (services/goals/goals-model-reach.ts).
 *   2026-10-27 — The kind `schedule-instruction`: a sibling agent's new instruction to another agent's
 *     ai schedule waits for the owner (services/schedule-instruction-hold.ts; secaudit2026oct26).
 *   2026-10-27 — The kind `refinery-definition`: where a mail refinery reads and files mail, changed by
 *     an app or an agent that may not run it, waits for the owner (refinery-record/definition-ask.ts; secaudit2026oct26).
 *   2026-10-27 — A second ask that moves a waiting question under the approval standard to other
 *     content (version, digest) asks its approvers again: the old notices and list items close as
 *     outdated and new ones go out under the same request id (secaudit2026oct26).
 *   2026-10-25 — The kind `subscription-price`: a renewal at a raised plan price waits for the buyer
 *     (commerce/subscription-price-ask.ts; secaudit2026oct22).
 *   2026-10-25 — A settled request's notices show the answer and lose their buttons (closeQuestion,
 *     by the notices' ref `publish-request:<id>`; the developer's review of the sandbox).
 *   2026-10-25 — A request may ask something other than making a thing public (`approval`): the
 *     kinds `extension-email-policy`, `crew-model` and `account-setting`. It names who answers (the
 *     owner, or the node's operators, who get the item and the notice with the account in the
 *     decision body) and says in plain words what is checked and why; the one who asked hears the
 *     answer either way through services/permission/approval-standard.ts tellAsker, a person and an app in the
 *     bell as well as an agent on its inbox (secaudit2026oct22, the developer's approval standard).
 *   2026-10-25 — The kind `internet-opening`: an agent or an app asks to open one app to the internet
 *     on a closed node (services/internet-opening/opening-door.ts).
 *   2026-10-22 — settleRequestsForRemovedTarget(): a deleted user skill or an uninstalled cortex
 *     settles every request still waiting on it `outdated`, and `digest` binds a skill's or a
 *     cortex's content beside its version (secaudit 2026-10,
 *     apply-skill.ts:applySkillPublish:semver-restarts-on-delete-recreate,
 *     apply-cortex.ts:applyCortexPublish:version-not-bound-to-manifest-or-reinstalled-libs).
 *   2026-10-21 — A request may be filed as a PART of another (`part_of` on the part, `parts` on the
 *     parent; parts.ts): the part gets no item and no notification of its own, waits as long as the
 *     parent, and the parent's item and notification name it. A parent that ends declined, expired or
 *     outdated settles its waiting parts the same way. A request without a link is unchanged (the
 *     picture of a gated public image job; the developer's one-press decision, 2026-10-21).
 *   2026-10-20 — memoryValueDigest() and settleRequestsForBinnedRecord(): a request binds the record's
 *     content digest beside its version (left out of the fingerprint), and a binned record settles
 *     every request still waiting on it `outdated` (secaudit 2026-10,
 *     apply-memory.ts:applyMemoryPublish:version-restarts-on-bin-takeover).
 *   2026-10-20 — The kind `consent`: a consent whose recipient is `*` reaches the same readers a
 *     public record does, so it asks the same gate (secaudit 2026-10,
 *     grantConsent:wildcard-recipient-skips-publish-gate).
 *   v1.0.0 — 2026-10-18 — Initial (plan doc-mvcn6c7e4e5q, V4.3).
 */
import { createHash, randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { addItem, closeItem, getItem } from '../open-items/open-items.js';
import { notify } from '../notify.js';
import { emitChange } from '../event-bus.js';
import { approverGhiis, closeQuestion, tellAsker, type Approver, type ApprovalOutcome } from '../permission/approval-standard.js';

/** The ref a request's notices carry, so its decision closes them (services/notifications/answers.ts). */
const questionRef = (id: string) => `publish-request:${id}`;
import { stableStringify } from '../../utils/stable-json.js';
import { inPublishQueue } from './queue.js';
import { logger } from '../../utils/logger.js';
import { stripTrailingSlashes } from '../../utils/url-validator.js';
import { PUBLISH_REQUEST_DAYS, publishRequestExpired } from './policy.js';
import { announcePart } from './internal/parts.js';
import { OPENS_NOTIF_KEY, opensWords, otherOpens, type PublishOpens } from './internal/opens.js';
import { publishRequestLink } from './internal/request-link.js';
import { mayStand } from '../ai-standing/words.js';
import { standingPageUrl } from '../ai-standing/page.js';
import { PUBLISH_PUBLIC_SCOPE } from '../../utils/scope-coverage.js';
import { publicUpdateItemView, publicUpdateSentence, type PublicUpdateItem } from './public-update-types.js';
import { CONTENT_BINDING_FIELDS, contentBindingMoved, contentMoved, requestRevision } from './revision.js';
import { announcePublicUpdate } from './public-update-notice.js';
import { dropHeldContent } from './public-update-content.js';

/** The path of the "Allow always" section for publish:public, as a notice's link. */
const standingLinkPath = (baseUrl: string): string => {
  const url = standingPageUrl(baseUrl, PUBLISH_PUBLIC_SCOPE);
  return url.slice(url.indexOf('/v1/'));
};

const SPEC = 'aimeat.publish-request/v1';
const MAX_WAITING = 20;
const ID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// What kind of content a request makes public: moved to kinds.ts at the 800-line limit, re-exported here.
import type { PublishKind } from './internal/kinds.js';
export type { PublishKind };
// Where a request is stored: records.ts, the one reader and writer of the record.
import { listRequestRecords, readRequestRecord, writeRequestRecord } from './records.js';
export { PUBLISH_REQUEST_PREFIX } from './records.js';

/** The stored state. A request whose `approval` names the operators reads `awaiting_operator` while it waits. */
export type PublishRequestState = 'awaiting_owner' | 'approved' | 'declined' | 'expired' | 'outdated';

/** Who asked. */
export interface PublishRequester {
  /** An agent's GAII, `eco:<app>#<owner>@<node>` for an app grant, or a person's GHII. */
  principal: string;
  kind: 'agent' | 'app' | 'person';
  /** The token's subject. */
  sub: string;
  /** The app of an app grant, `publisher/filename`: `principal` holds no publisher. Absent on a request filed before 2026-12-26. */
  app?: string;
}

/**
 * Did the same agent, person or app ask both? Two publishers' apps of one file name have one
 * `principal` in an account, so the app's own reference is compared where both carry it. A request
 * filed before it was recorded is known by its principal alone, as it was.
 */
export function sameRequester(a: Pick<PublishRequester, 'principal' | 'app'>, b: Pick<PublishRequester, 'principal' | 'app'>): boolean {
  return a.principal === b.principal && (!a.app || !b.app || a.app === b.app);
}

/**
 * A request that asks something other than making a thing public (services/permission/approval-standard.ts):
 * who answers it, and what is checked and why, in plain English an AI passes on. The approver's
 * notice says it from `i18n` in the reader's language.
 */
export interface ApprovalAsk {
  approver: Approver;
  /** What the one who asked wants, as the phrase after "asks to": "let the extension mailer send email to any address". */
  asks: string;
  /** Why the node checks it first, in one or two sentences. */
  why: string;
  /** The word an agent of the owner must hold to approve it. Absent: being the owner's agent is enough. */
  approve_scope?: string;
  /** Every word such an agent must hold, when it is more than one (`approve_scope` is the first of them). */
  approve_scopes?: string[];
  /** Only the owner signed in themselves allows it, never an agent or an app: it confirms a fact about the owner (policy.ts). */
  in_person?: boolean;
  /** `asks` shows only the start of what is approved: the push carries no buttons, so the press opens the page that shows all of it. */
  read_first?: boolean;
  /** The two buttons' own words, when Allow and Don't allow do not say what they do: English, and the locale key under `notiftext.` whose `.allow` and `.deny` say them. */
  labels?: { allow: string; deny: string; key: string };
  /** Where the person changes it later, shown on the answered notice: a page and its locale key under `notiftext.`. */
  change?: { link: string; key: string };
  /** The approver notice's locale key under `notiftext.` and its variables (names, never sentences). */
  i18n: { key: string; vars: Record<string, string> };
}

export interface PublishRequest {
  spec: typeof SPEC;
  id: string;
  kind: PublishKind;
  /**
   * What the change is made to, as the applier of `kind` reads it: ids and names only, never content.
   * `version` (where the kind has one) is the content's version when it was asked: an approval of a
   * target whose content changed since is settled `outdated`, so nothing the owner did not see goes out.
   */
  target: Record<string, string | number>;
  /** The English phrase a person reads for the target: "the record notes.trip", "the app quiz.html". */
  title: string;
  /** The target's own name, without words of any language: "notes.trip", "quiz.html". */
  name: string;
  /** The one field the request changes, from what to what. */
  change: { field: string; from: unknown; to: unknown };
  requested_by: PublishRequester;
  state: PublishRequestState;
  created_at: string;
  expires_at: string;
  decided_at: string | null;
  decided_by: string | null;
  /** `skipped`: on an approved `public-update`, the keys left as they were because they changed after the change was made;
   *  on an approved cortex, the parts that stayed closed (services/cortex/parts.ts PartKeptClosed). */
  outcome: { reason?: string; url?: string; skipped?: string[] } | null;
  item_id: string | null;
  fingerprint: string;
  /** This request is part of another (parts.ts): the parent's id. It has no item or notification of
   *  its own, and the parent's decision decides it too. Absent on every request filed alone. */
  part_of?: string;
  /** The ids of the requests filed as parts of this one. Absent when it has none. */
  parts?: string[];
  /** Present on a request that makes nothing public: who answers, and what is checked and why. */
  approval?: ApprovalAsk;
  /** The items the question put on the operators' lists, one per operator (approval.approver 'operators'). */
  approver_items?: Array<{ ghii: string; id: string }>;
  /** Kind `public-update`: the public items whose new content waits, one per key (public-update.ts). */
  updates?: PublicUpdateItem[];
  /** Kind `cortex`: the boards that become public with it. Absent when none does. */
  opens?: PublishOpens[];
}

export type PublishRequestFail = { ok: false; status: number; code: string; message: string };

/** What an applier answers: done (with the public address when there is one), or why not. */
export type PublishApplyResult = { ok: true; url?: string; skipped?: string[] } | { ok: false; reason: string };

/** Who pressed approve: their account in person, or the agent's principal, and whether a person or an AI (decide.ts). */
export interface PublishDecidedBy { by: string; kind: 'ai' | 'human' }

/** Makes one approved request's target public as the owner (appliers.ts, apply-<kind>.ts). */
export type PublishApplier = (ctx: PublishStoreCtx, ownerGhii: string, request: PublishRequest, decided?: PublishDecidedBy) => Promise<PublishApplyResult>;
const fail = (status: number, code: string, message: string): PublishRequestFail => ({ ok: false, status, code, message });

export interface PublishStoreCtx { storage: Storage; config: AimeatConfig }

const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');

/**
 * The digest of a record's value that a request binds beside its version (`target.digest`, and
 * `target.entry_digests` for a knowledge package). A version is not unique over a key's lifetime: a
 * binned key re-created by a create-if-absent write starts again at version 1, so the version alone
 * let an approval publish content written after the request (secaudit 2026-10,
 * apply-memory.ts:applyMemoryPublish:version-restarts-on-bin-takeover). Canonical JSON, so the two
 * backends give the same digest for the same value.
 */
export function memoryValueDigest(value: unknown): string {
  return sha256(stableStringify(value ?? null));
}

/**
 * Take a waiting question back from its approvers without deciding it: its list items close and its
 * notices lose their buttons, shown as outdated. The request itself stays waiting.
 */
async function withdrawQuestion(ctx: PublishStoreCtx, ownerGhii: string, request: PublishRequest): Promise<void> {
  const lists = [...(request.item_id ? [{ ghii: ownerGhii, id: request.item_id }] : []), ...(request.approver_items ?? [])];
  for (const it of lists) {
    try {
      if (await getItem(ctx.storage, it.ghii, it.id)) await closeItem(ctx.storage, it.ghii, it.id, 'person');
      emitChange('open-items', it.ghii);
    } catch (err) {
      logger.warn('Publish request: could not close a list item of a moved question', { owner: it.ghii, id: request.id, error: String(err) });
    }
  }
  await closeQuestion(ctx, {
    recipients: await approverGhiis(ctx, ownerGhii, waitingFor(request)),
    ref: questionRef(request.id), outcome: 'outdated', decidedBy: null,
  });
}

/** Where the owner answers: the Notifications page, which shows Approve and Decline. */
export function approveUrl(baseUrl: string): string {
  return `${stripTrailingSlashes(baseUrl)}/v1/profile?tab=notifications`;
}

function asRequest(value: unknown): PublishRequest | null {
  const v = value as PublishRequest | undefined;
  return v && v.spec === SPEC && typeof v.id === 'string' && v.target && v.change && v.requested_by ? v : null;
}

export async function readPublishRequest(storage: Storage, ownerGhii: string, id: string): Promise<PublishRequest | null> {
  if (!ID_SHAPE.test(id)) return null;
  return asRequest(await readRequestRecord(storage, ownerGhii, id));
}

/** Every request on this account, newest first. */
export async function listPublishRequests(storage: Storage, ownerGhii: string): Promise<PublishRequest[]> {
  return (await listRequestRecords(storage, ownerGhii)).map(asRequest).filter((r): r is PublishRequest => !!r)
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
}

/** The state a reader is told: a waiting request past its expiry is expired, written or not. */
export function effectiveState(request: PublishRequest, now = Date.now()): PublishRequestState {
  return request.state === 'awaiting_owner' && publishRequestExpired(request, now) ? 'expired' : request.state;
}

/** Who answers a waiting request: the owner, unless its `approval` names the operators. */
export function waitingFor(request: Pick<PublishRequest, 'approval'>): Approver {
  return request.approval?.approver ?? 'owner';
}

/** How many items of a grouped request a list shows; one request read alone shows all (`allItems`). */
const LISTED_ITEMS = 50;

/**
 * The request as a door answers it. A waiting question for the operators reads `awaiting_operator`.
 * A grouped `public-update` request carries `item_count` and its `items` (key, kind, size, when):
 * the first fifty in a list, all of them when one request is read.
 */
export function summarizePublishRequest(request: PublishRequest, now = Date.now(), opts: { allItems?: boolean } = {}) {
  const state = effectiveState(request, now);
  const updates = request.updates;
  const revision = requestRevision(request);
  return {
    id: request.id,
    kind: request.kind,
    state: state === 'awaiting_owner' && waitingFor(request) === 'operators' ? 'awaiting_operator' as const : state,
    waiting_for: waitingFor(request),
    ...(request.approval ? { asks: request.approval.asks, why: request.approval.why } : {}),
    title: request.title,
    name: request.name,
    target: request.target,
    change: request.change,
    ...(request.opens ? { opens: request.opens } : {}),
    requested_by: { principal: request.requested_by.principal, kind: request.requested_by.kind },
    created_at: request.created_at,
    expires_at: request.expires_at,
    decided_at: request.decided_at,
    decided_by: request.decided_by,
    outcome: request.outcome,
    ...(request.part_of ? { part_of: request.part_of } : {}),
    ...(request.parts?.length ? { parts: request.parts } : {}),
    ...(updates ? {
      item_count: updates.length,
      items: (opts.allItems ? updates : updates.slice(0, LISTED_ITEMS)).map(publicUpdateItemView),
    } : {}),
    // An approval that sends it is applied only while the request still asks this (decide.ts).
    ...(revision ? { revision } : {}),
  };
}

/**
 * Is `principal` of the account `ownerGhii`: the person, or one of their agents, app grants or
 * ecosystem apps (`<name>#<owner GHII>`)? Another account's person, agent or visitor is not.
 */
function askedFromAccount(principal: string, ownerGhii: string): boolean {
  return principal === ownerGhii || principal.endsWith(`#${ownerGhii}`);
}

/** Store a request record as it stands (public-update.ts adds an item to a waiting request with it). */
export async function putRequest(storage: Storage, ownerGhii: string, request: PublishRequest): Promise<void> {
  await writeRequestRecord(storage, ownerGhii, request.id, request);
}

/** The name a person reads for who asked: the agent's name, or the app's. */
export function requesterName(r: PublishRequester): string {
  const hash = r.principal.indexOf('#');
  return hash > 0 ? r.principal.slice(0, hash).replace(/^eco:/, '') : r.principal;
}

/** The sentence the one who asked reads for a request that makes nothing public. */
function approvalSentence(request: PublishRequest, words: ApprovalAsk, state: PublishRequestState, by: string | null): string {
  const what = `your request to ${words.asks}`;
  const cap = `${what.charAt(0).toUpperCase()}${what.slice(1)}`;
  const who = words.approver === 'operators' ? 'An operator of this node' : by && by.includes('#') ? `${by.split('#')[0]}, in the owner's name,` : 'The owner';
  switch (state) {
    case 'approved': return `${who} allowed ${what}. It is in effect now.`;
    case 'declined': return `${who} did not allow ${what}. Nothing changed.`;
    case 'expired': return `${cap} expired before anyone answered it. Nothing changed. Ask again if it is still needed.`;
    case 'outdated': return `${cap} can no longer be carried out as asked: ${request.outcome?.reason ?? 'it changed after you asked'}. Nothing changed. Ask again.`;
    default: return `${cap} is waiting for ${words.approver === 'operators' ? "this node's operators" : 'the owner'}.`;
  }
}

function outcomeSentence(request: PublishRequest, state: PublishRequestState, by: string | null): string {
  if (request.approval) return approvalSentence(request, request.approval, state, by);
  if (request.kind === 'public-update') return publicUpdateSentence(request.updates?.length ?? 0, state, by, request.outcome?.skipped);
  const what = `your request to make ${request.title} public`;
  const cap = `${what.charAt(0).toUpperCase()}${what.slice(1)}`;
  switch (state) {
    case 'approved': {
      const who = by && by.includes('#') ? `${by.split('#')[0]} approved ${what} in the owner's name` : `The owner approved ${what}`;
      return `${who}, and it is public now.${request.outcome?.url ? ` Address: ${request.outcome.url}` : ''}`;
    }
    case 'declined': return `${cap} was declined. It stays as it is.`;
    case 'expired': return `${cap} expired before anyone decided it. It stays as it is. Ask again if it is still needed.`;
    case 'outdated': return `${cap} can no longer be carried out as asked: ${request.outcome?.reason ?? 'it changed after you asked'}. It stays as it is. Ask again.`;
    default: return `${cap} is waiting for the owner.`;
  }
}

/** The draft a door hands over: everything but the bookkeeping. */
export type PublishRequestDraft = Pick<PublishRequest, 'kind' | 'target' | 'title' | 'name' | 'change' | 'requested_by' | 'part_of' | 'approval' | 'updates' | 'opens'>;

/**
 * Put a request in front of the owner. Changes nothing about the target. Returns the standing
 * request when the same principal already asked for the same change of the same target and it is
 * still waiting; when the target was written again in between, the standing request now names the
 * new version, because the one who asked has asked again for what is there now. When that moves it to
 * other content, its old notices and items close as outdated and it is announced again.
 */
export async function filePublishRequest(
  ctx: PublishStoreCtx, ownerGhii: string, draft: PublishRequestDraft,
): Promise<{ ok: true; request: PublishRequest; alreadyWaiting: boolean } | PublishRequestFail> {
  const { storage } = ctx;
  // The version and the content digests are left out: a second ask about the same target is the same request.
  const where = Object.fromEntries(Object.entries(draft.target).filter(([k]) => !CONTENT_BINDING_FIELDS.has(k)));
  const fingerprint = sha256(stableStringify({
    kind: draft.kind, by: draft.requested_by.principal, target: where, to: draft.change.to,
  }));
  return inPublishQueue(ctx, ownerGhii, async () => {
    const now = Date.now();
    const all = await listPublishRequests(storage, ownerGhii);
    for (const old of all.filter(r => r.state === 'awaiting_owner' && publishRequestExpired(r, now))) {
      await settlePublishRequest(ctx, ownerGhii, old, 'expired', { by: null });
    }
    const waiting = all.filter(r => r.state === 'awaiting_owner' && !publishRequestExpired(r, now));
    const same = waiting.find(r => r.fingerprint === fingerprint && sameRequester(r.requested_by, draft.requested_by));
    if (same) {
      if (stableStringify(same.target) === stableStringify(draft.target)
        && stableStringify(same.opens ?? []) === stableStringify(draft.opens ?? [])) return { ok: true as const, request: same, alreadyWaiting: true };
      // Its words move with it: an action may have been renamed since (services/catalogue/action-ask.ts).
      const moved: PublishRequest = { ...same, target: draft.target, change: draft.change, title: draft.title, name: draft.name };
      if (draft.opens) moved.opens = draft.opens;
      else delete moved.opens;
      // A question under the approval standard names the code its approver confirms. When the ask
      // moves it to other content, the approvers are asked again about that content: the notices and
      // list items they had lose their buttons, and new ones go out under the same request id, so a
      // press answers what they were last shown (secaudit2026oct26).
      const words = draft.approval ?? same.approval;
      if (words && contentBindingMoved(same.target, draft.target)) {
        await withdrawQuestion(ctx, ownerGhii, same);
        const asked: PublishRequest = { ...moved, approval: words, item_id: null };
        delete asked.approver_items;
        await announceApproval(ctx, ownerGhii, asked, words, requesterName(draft.requested_by));
        return { ok: true as const, request: asked, alreadyWaiting: true };
      }
      // An ordinary request is asked again the same way when its content changed (secaudit2026oct31w2
      // round 12). A part is a file request, whose target binds no content field, so it never moves.
      // So is one that opens other boards than the owner was told of.
      if (!words && !same.part_of && (contentMoved(same.target, draft.target) || otherOpens(same.opens, draft.opens))) {
        await withdrawQuestion(ctx, ownerGhii, same);
        const asked: PublishRequest = { ...moved, item_id: null };
        const who = requesterName(draft.requested_by);
        await announcePublish(ctx, ownerGhii, asked, who);
        for (const id of asked.parts ?? []) {
          const part = await readPublishRequest(storage, ownerGhii, id);
          if (part && part.state === 'awaiting_owner' && part.part_of === asked.id) await announcePart(ctx, ownerGhii, who, asked, part);
        }
        return { ok: true as const, request: asked, alreadyWaiting: true };
      }
      await putRequest(storage, ownerGhii, moved);
      return { ok: true as const, request: moved, alreadyWaiting: true };
    }
    // The account's own principals and other accounts' are counted apart, each up to MAX_WAITING, so
    // another account's questions (a workflow's steps, a channel delegation) never fill the slots
    // the owner's own agents and apps ask in (F-21875afb9b).
    const own = askedFromAccount(draft.requested_by.principal, ownerGhii);
    if (waiting.filter(r => askedFromAccount(r.requested_by.principal, ownerGhii) === own).length >= MAX_WAITING) {
      return fail(409, 'TOO_MANY_REQUESTS', own
        ? `${MAX_WAITING} requests from this account already wait for an answer. Some need to be answered before another one is filed.`
        : `${MAX_WAITING} requests from other accounts already wait for an answer on this account. Some need to be answered before another one is filed.`);
    }
    const request: PublishRequest = {
      spec: SPEC, id: randomUUID(), ...draft,
      state: 'awaiting_owner',
      created_at: new Date(now).toISOString(),
      expires_at: new Date(now + PUBLISH_REQUEST_DAYS * 86_400_000).toISOString(),
      decided_at: null, decided_by: null, outcome: null, item_id: null,
      fingerprint,
    };
    const who = requesterName(draft.requested_by);
    // A part (parts.ts): filed under a parent that still waits, it gets no item and no notification of
    // its own, waits exactly as long as the parent, and the parent's item and notification name it.
    // A parent that is gone or decided leaves the part a request of its own, filed as any other.
    delete request.part_of;
    const parent = draft.part_of && draft.part_of !== request.id ? waiting.find(r => r.id === draft.part_of) : undefined;
    if (parent) {
      const part: PublishRequest = { ...request, part_of: parent.id, expires_at: parent.expires_at };
      await putRequest(storage, ownerGhii, part);
      const linked: PublishRequest = { ...parent, parts: [...(parent.parts ?? []), part.id] };
      await putRequest(storage, ownerGhii, linked);
      await announcePart(ctx, ownerGhii, requesterName(parent.requested_by), linked, part);
      logger.info('Publish request filed as a part', {
        event: 'publish.request_filed', owner: ownerGhii, id: part.id, kind: draft.kind,
        by: draft.requested_by.principal, part_of: parent.id,
      });
      return { ok: true as const, request: part, alreadyWaiting: false };
    }
    if (draft.approval) {
      await announceApproval(ctx, ownerGhii, request, draft.approval, who);
      return { ok: true as const, request, alreadyWaiting: false };
    }
    if (draft.kind === 'public-update') {
      // One grouped request per asking principal, with its list (public-update-notice.ts).
      request.item_id = await announcePublicUpdate(storage, ownerGhii, request, who, publishRequestLink(request), alwaysAction(ctx, request));
      await putRequest(storage, ownerGhii, request);
      return { ok: true as const, request, alreadyWaiting: false };
    }
    await announcePublish(ctx, ownerGhii, request, who);
    logger.info('Publish request filed', {
      event: 'publish.request_filed', owner: ownerGhii, id: request.id, kind: draft.kind,
      by: draft.requested_by.principal, item: request.item_id,
    });
    return { ok: true as const, request, alreadyWaiting: false };
  });
}

/**
 * Put a publish request in front of the owner: an item on the owner's list and a notice with Approve
 * and Decline on the decision door. Stores the request with its item.
 */
async function announcePublish(ctx: PublishStoreCtx, ownerGhii: string, request: PublishRequest, who: string): Promise<void> {
  const { storage } = ctx;
  const item = await addItem(storage, ownerGhii, {
    title: `${who} asks to make ${request.title} public`.slice(0, 200),
    kind: 'decision',
    origin: request.requested_by.principal,
    object: { type: 'publish-request', id: request.id },
    by: 'ai',
  });
  request.item_id = item?.id ?? null;
  await putRequest(storage, ownerGhii, request);

  const door = `/v1/publish-requests/${request.id}/decision`;
  // An organism asked to be `listed` goes to the directory, so its question has words of its own.
  const listed = request.kind === 'organism' && request.change.to === 'listed';
  const boards = opensWords(request.opens ?? []);
  // Approve names the content this notice is about, which a second ask may move (revision.ts).
  const revision = requestRevision(request);
  // The English here is the fallback and what a push carries; the page says it from the i18n key.
  await notify(storage, ownerGhii, {
    type: 'publish_request',
    title: `${who} asks to make ${request.title} public`,
    body: listed
      ? 'Anyone can browse the directory, also people who are not signed in, and its content follows the same rules as in a public shared place. If you approve, it is in the directory at once. If you decline, it stays as it is.'
      : `Public means anyone can read it, also people who are not signed in. ${boards ? `Boards that become public with it, with the number of posts in each: ${boards}. ` : ''}If you approve, it is public at once. If you decline, it stays as it is.`,
    link: publishRequestLink(request),
    i18n: boards
      ? { key: OPENS_NOTIF_KEY, vars: { who, what: request.name, boards } }
      : { key: listed ? 'publish_request_listed' : 'publish_request', vars: { who, what: request.name } },
    ref: questionRef(request.id),
    actions: [
      { id: 'approve', label: 'Approve', kind: 'api', method: 'POST', endpoint: door, body: { decision: 'approve', ...(revision ? { revision } : {}) }, style: 'primary' },
      { id: 'decline', label: 'Decline', kind: 'api', method: 'POST', endpoint: door, body: { decision: 'decline' }, style: 'default' },
      // An agent's request: the setting that lets every AI of the person make things public without
      // asking each time (services/ai-standing/; Jouni, 2026-11-20), when the node lets it stand.
      ...alwaysAction(ctx, request),
    ],
  });
  emitChange('open-items', ownerGhii);
  emitChange('notifications', ownerGhii);
}

/** "Allow always, for all my AIs" on an agent's request, when the node lets publish:public stand. */
function alwaysAction(ctx: PublishStoreCtx, request: PublishRequest) {
  return request.requested_by.kind === 'agent' && mayStand(ctx.config, PUBLISH_PUBLIC_SCOPE)
    ? [{ id: 'always', label: 'Allow always, for all my AIs', kind: 'navigate' as const, link: standingLinkPath(ctx.config.baseUrl), style: 'default' as const, i18n: { key: 'publish_request.always' } }]
    : [];
}

/**
 * Put a request that makes nothing public in front of whoever answers it (services/approval-
 * standard.ts): an item on each answerer's list and a notice that says what is checked and why, with
 * Allow and Don't allow. A question for the operators carries the account in the decision body, since
 * the operator answers from their own session; the account's holder hears of it without buttons when
 * they are not an operator themselves.
 */
async function announceApproval(ctx: PublishStoreCtx, ownerGhii: string, request: PublishRequest, words: ApprovalAsk, who: string): Promise<void> {
  const { storage } = ctx;
  const to = await approverGhiis(ctx, ownerGhii, words.approver);
  const items: Array<{ ghii: string; id: string }> = [];
  for (const ghii of to) {
    const item = await addItem(storage, ghii, {
      title: `${who} asks to ${words.asks}`.slice(0, 200),
      kind: 'decision',
      origin: request.requested_by.principal,
      object: { type: 'publish-request', id: request.id },
      by: request.requested_by.kind === 'person' ? 'person' : 'ai',
    });
    if (item?.id) items.push({ ghii, id: item.id });
  }
  const own = items.find(i => i.ghii === ownerGhii);
  request.item_id = own?.id ?? null;
  const others = items.filter(i => i.ghii !== ownerGhii);
  if (others.length) request.approver_items = others;
  await putRequest(storage, ownerGhii, request);

  const door = `/v1/publish-requests/${request.id}/decision`;
  const account = words.approver === 'operators' ? { account: ownerGhii } : {};
  const vars = { who, ...words.i18n.vars };
  // Allow names what this notice shows, when the question can move to other code (revision.ts).
  const revision = requestRevision(request);
  const allow = words.labels ? { label: words.labels.allow, key: `${words.labels.key}.allow` } : { label: 'Allow', key: 'approval_request.allow' };
  const deny = words.labels ? { label: words.labels.deny, key: `${words.labels.key}.deny` } : { label: 'Don\'t allow', key: 'approval_request.deny' };
  for (const ghii of to) {
    await notify(storage, ghii, {
      type: 'approval_request',
      title: `${who} asks to ${words.asks}`,
      body: `${words.why} If you allow it, it is in effect at once. If you do not, nothing changes. ${who} hears the answer either way.`,
      link: '/v1/profile?tab=notifications',
      i18n: { key: words.i18n.key, vars },
      ref: questionRef(request.id),
      ...(words.read_first ? { readFirst: true } : {}),
      actions: [
        { id: 'deny', label: deny.label, kind: 'api', method: 'POST', endpoint: door, body: { decision: 'decline', ...account }, style: 'default', i18n: { key: deny.key } },
        { id: 'allow', label: allow.label, kind: 'api', method: 'POST', endpoint: door, body: { decision: 'approve', ...account, ...(revision ? { revision } : {}) }, style: 'primary', i18n: { key: allow.key } },
      ],
    });
    emitChange('notifications', ghii);
    emitChange('open-items', ghii);
  }
  if (!to.includes(ownerGhii)) {
    // The account the question is about hears of it; the operators answer it.
    await notify(storage, ownerGhii, {
      type: 'approval_request_sent',
      title: `${who} asked this node's operators to ${words.asks}`,
      body: `${words.why} It waits for an operator. You hear the answer here.`,
      link: '/v1/profile?tab=notifications',
      i18n: { key: `${words.i18n.key}_sent`, vars },
    });
  }
  logger.info('Approval request filed', {
    event: 'publish.request_filed', owner: ownerGhii, id: request.id, kind: request.kind,
    by: request.requested_by.principal, approver: words.approver, to: to.length,
  });
}

/** The outcome word the approval standard tells the one who asked. */
function outcomeOf(state: Exclude<PublishRequestState, 'awaiting_owner'>): ApprovalOutcome {
  return state === 'approved' ? 'allowed' : state;
}

/**
 * Record how a request ended, close the item it put on the owner's list, and tell the one who asked.
 * `by` is who decided: the owner's GHII, an agent's GAII, or null when time decided.
 */
export async function settlePublishRequest(
  ctx: PublishStoreCtx, ownerGhii: string, request: PublishRequest, state: Exclude<PublishRequestState, 'awaiting_owner'>,
  how: { by: string | null; outcome?: PublishRequest['outcome']; /** A part decided by its parent's decision (parts.ts). */ withParent?: boolean; /** The agent that asked is removed, so nobody is told. */ askerGone?: boolean },
): Promise<PublishRequest> {
  const { storage } = ctx;
  const settled: PublishRequest = {
    ...request, state,
    decided_at: new Date().toISOString(),
    decided_by: how.by,
    outcome: how.outcome ?? request.outcome,
  };
  await putRequest(storage, ownerGhii, settled);
  // A grouped request's held content goes with it, however it ended: an approval applied what it
  // could, and a decline or an expiry drops it (public-update-content.ts).
  if (request.kind === 'public-update') await dropHeldContent(ctx, request.id);

  const closedBy = how.by && how.by.includes('#') ? 'ai' as const : 'person' as const;
  const lists = [
    ...(request.item_id ? [{ ghii: ownerGhii, id: request.item_id }] : []),
    ...(request.approver_items ?? []),
  ];
  for (const it of lists) {
    try {
      if (await getItem(storage, it.ghii, it.id)) await closeItem(storage, it.ghii, it.id, closedBy);
      if (it.ghii !== ownerGhii) emitChange('open-items', it.ghii);
    } catch (err) {
      logger.warn('Publish request: could not close a list item', { owner: it.ghii, id: request.id, error: String(err) });
    }
  }

  // The question's notices show the answer and lose their buttons, for whoever it went to
  // (services/permission/approval-standard.ts closeQuestion; the developer, 2026-10-25).
  await closeQuestion(ctx, {
    recipients: await approverGhiis(ctx, ownerGhii, waitingFor(request)),
    ref: questionRef(request.id), outcome: outcomeOf(state), decidedBy: how.by,
    ...(request.approval?.change ? { change: request.approval.change } : {}),
  });

  // The one who asked hears the answer, Allow and Don't allow alike (services/permission/approval-standard.ts).
  // A publish request asked by an app was told to the owner by the owner's own press, or by the
  // agent-decided notice below, so only its agent asker gets a message, as before.
  if (!how.askerGone && (request.approval || request.requested_by.kind === 'agent')) {
    await tellAsker(ctx, {
      accountGhii: ownerGhii,
      asker: request.requested_by.principal,
      outcome: outcomeOf(state),
      sentence: outcomeSentence(settled, state, how.by),
      what: request.name,
      decidedBy: how.by,
      contextId: request.id,
      data: { kind: request.kind, target: request.target, state, ...(settled.outcome ?? {}) },
      messageKind: 'publish-request',
      link: '/v1/profile?tab=notifications',
    });
  }

  // A part decided with its parent is told to the owner once, by the parent's own notice. A request
  // the operators answer is told to the account by tellAsker and by its own notice at filing.
  if (!request.approval && how.by && how.by.includes('#') && (state === 'approved' || state === 'declined') && !how.withParent) {
    const agentName = how.by.split('#')[0];
    const asker = requesterName(request.requested_by);
    await notify(storage, ownerGhii, {
      type: 'publish_request_decided',
      title: `${agentName} ${state === 'approved' ? 'made' : 'kept'} ${request.title} ${state === 'approved' ? 'public' : 'as it was'}`,
      body: state === 'approved'
        ? `${asker} asked for it, and ${agentName} approved it in your name.`
        : `${asker} asked for it, and ${agentName} declined it in your name.`,
      link: publishRequestLink(request),
      i18n: {
        key: state === 'approved' ? 'publish_request_approved_by_agent' : 'publish_request_declined_by_agent',
        vars: { by: agentName, who: asker, what: request.name },
      },
    });
    emitChange('notifications', ownerGhii);
  }

  emitChange('open-items', ownerGhii);
  logger.info('Publish request settled', {
    event: 'publish.request_settled', owner: ownerGhii, id: request.id, state, by: how.by,
  });

  // A part follows its parent when the parent ends without being made public: declined, expired or
  // outdated, so nothing waits behind an item that is gone (parts.ts). An approval applies its parts
  // in decide.ts, where each one is checked as its own request.
  if (state !== 'approved') {
    for (const id of request.parts ?? []) {
      const part = await readPublishRequest(storage, ownerGhii, id);
      if (!part || part.state !== 'awaiting_owner' || part.part_of !== request.id) continue;
      await settlePublishRequest(ctx, ownerGhii, part, state, {
        by: how.by, withParent: true,
        ...(state === 'outdated' ? { outcome: { reason: `${request.title} it belongs to could not be made public` } } : {}),
      });
    }
  }
  return settled;
}

/** Does this waiting request name the record (namespace, key): a memory record, or a knowledge package's manifest or entry? */
function namesRecord(request: PublishRequest, namespace: string, key: string): boolean {
  if (String(request.target.namespace ?? '') !== namespace) return false;
  if (request.kind === 'memory') return String(request.target.key ?? '') === key;
  if (request.kind !== 'knowledge') return false;
  if (`packages/${String(request.target.package_id ?? '')}/manifest` === key) return true;
  try {
    const entries = JSON.parse(String(request.target.entries ?? '{}')) as Record<string, unknown>;
    return !!entries && typeof entries === 'object' && Object.prototype.hasOwnProperty.call(entries, key);
  } catch (err) {
    // A damaged entry list names nothing here; the applier refuses it on approval.
    logger.warn('Publish request: the entry list of a knowledge request does not parse', { id: request.id, error: String(err) });
    return false;
  }
}

/**
 * A record went into the bin: every request still waiting on it is settled `outdated`, and the one
 * who asked is told. What the owner would approve is gone, and a later write at the same key starts a
 * new life (a create-if-absent write takes the binned row over at version 1), so approving the old
 * request would publish content written after it (secaudit 2026-10,
 * apply-memory.ts:applyMemoryPublish:version-restarts-on-bin-takeover). Best-effort: a failure here
 * leaves the delete done, and the applier's version and digest check still refuses the approval.
 */
export async function settleRequestsForBinnedRecord(
  ctx: PublishStoreCtx, ownerGhii: string, namespace: string, key: string,
): Promise<number> {
  try {
    const waitingOnIt = async (): Promise<PublishRequest[]> => {
      const now = Date.now();
      return (await listPublishRequests(ctx.storage, ownerGhii))
        .filter(r => r.state === 'awaiting_owner' && !publishRequestExpired(r, now) && namesRecord(r, namespace, key));
    };
    return await inPublishQueue(ctx, ownerGhii, async () => {
      const waiting = await waitingOnIt();
      for (const r of waiting) {
        await settlePublishRequest(ctx, ownerGhii, r, 'outdated', {
          by: null, outcome: { reason: `the record ${key} was deleted after the request was made` },
        });
      }
      return waiting.length;
    }, async () => (await waitingOnIt()).length > 0) ?? 0;
  } catch (err) {
    logger.warn('Publish request: could not settle the requests on a deleted record', { owner: ownerGhii, namespace, key, error: String(err) });
    return 0;
  }
}

/**
 * A user skill was deleted, a cortex uninstalled or a workspace workflow removed: every request still
 * waiting on it is settled `outdated`, and the one who asked is told. `where` names the target by the
 * fields its kind files (a skill: owner and name; a cortex: name; a workflow step: organism, and ws
 * and workflow when one is named; a schedule: schedule). A skill created again under the same name starts at
 * version 1.0.0 again, and a cortex installed again may take the same version, so an approval of the
 * old request would publish content written after it; a request filed before the content digest
 * existed has only its version to hold it (secaudit 2026-10,
 * apply-skill.ts:applySkillPublish:semver-restarts-on-delete-recreate,
 * apply-cortex.ts:applyCortexPublish:version-not-bound-to-manifest-or-reinstalled-libs).
 * Best-effort, as settleRequestsForBinnedRecord: the removal stays done either way.
 *
 * A removed agent settles the requests that would give it something (services/agent/internal/forget-agent-grants.ts).
 * `gone` is that agent's GAII: a request it asked itself is settled without a message to it, because a
 * new agent of the same name has the same address. That clearing keeps a list of what failed, so it
 * calls settleRequestsForRemovedAgent, which throws.
 */
export async function settleRequestsForRemovedTarget(
  ctx: PublishStoreCtx, ownerGhii: string, kind: RemovedTargetKind, where: Record<string, string>, what: string,
): Promise<number> {
  try {
    return await settleRequestsForRemovedAgent(ctx, ownerGhii, kind, where, what);
  } catch (err) {
    logger.warn('Publish request: could not settle the requests on a removed target', { owner: ownerGhii, kind, ...where, error: String(err) });
    return 0;
  }
}

type RemovedTargetKind = 'skill' | 'intake-form' | 'cortex' | 'workflow-step' | 'company-page-write' | 'living-ai-spend' | 'goal-model-spend' | 'crew-model' | 'schedule-instruction';

/** settleRequestsForRemovedTarget for the clearing of a removed agent: a failure is the caller's to handle. */
export async function settleRequestsForRemovedAgent(
  ctx: PublishStoreCtx, ownerGhii: string, kind: RemovedTargetKind, where: Record<string, string>, what: string, gone?: string,
): Promise<number> {
  const waitingOnIt = async (): Promise<PublishRequest[]> => {
    const now = Date.now();
    return (await listPublishRequests(ctx.storage, ownerGhii))
      .filter(r => r.kind === kind && r.state === 'awaiting_owner' && !publishRequestExpired(r, now)
        && Object.entries(where).every(([field, value]) => String(r.target[field] ?? '') === value));
  };
  return await inPublishQueue(ctx, ownerGhii, async () => {
    const waiting = await waitingOnIt();
    for (const r of waiting) {
      await settlePublishRequest(ctx, ownerGhii, r, 'outdated', {
        by: null, outcome: { reason: `${what} was removed after the request was made` },
        ...(gone && r.requested_by.principal === gone ? { askerGone: true } : {}),
      });
    }
    return waiting.length;
  }, async () => (await waitingOnIt()).length > 0) ?? 0;
}
