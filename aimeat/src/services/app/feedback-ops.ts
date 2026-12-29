/**
 * @file src/services/app/feedback-ops.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description App feedback as operations, each answering an AppOpOutcome that the REST routes
 *   (routes/apps/feedback.ts) and the MCP tools (mcp/app-feedback.ts) both return, so the who-may
 *   test, the refusals and the messages are written once.
 *
 *   WHO MAY DO WHAT.
 *     - Give feedback: anybody signed in on this node, in person or through their agent, on an app
 *       whose owner turned feedback on (`on` or `hidden`), except the app's owner. Signing in is
 *       required, because without an account no answer can come back (Jouni, 2026-12-12).
 *     - Read: the people inside the build (the owner, the owner's agents, the app's own token, anybody
 *       holding a development right: the draft endpoints' test) read every item; a giver reads their
 *       own. Nobody else reaches an app the operator hid or one its audience does not admit them to.
 *     - Handle (status, answer, raise into the wish list): the people inside the build, and their
 *       agents (Jouni, 2026-12-12: an agent may raise an item into the wish list).
 *     - Withdraw: the giver their own item, the owner any item. An app's token has the owner's half, and
 *       the list over every app, on its own app only.
 *
 *   THE ORDER IS THE CHECK. Every refusal (the switch, the caps, the account's send limit) is made
 *   before the item is written, and an item whose opening message could not be delivered is taken
 *   back out, so a record never holds feedback its author was not told about.
 * @structure
 *   readFeedbackFor · sendFeedbackFor · updateFeedbackFor · raiseFeedbackFor · withdrawFeedbackFor ·
 *   myAppsFeedbackFor · stampPendingFixes · feedbackItemView
 * @usage return sendAppOp(res, config.nodeId, await sendFeedbackFor(storage, config, req.auth!, refOf(req), req.body));
 * @version-history
 *   2026-12-29 — A new item is refused with 409 FEEDBACK_FULL when every item the app may hold is open; it
 *     was stored past the cap (security review portion 92, K-4).
 *   2026-12-29 — The list over every app and the owner's removal ask actsForThisApp too: an app of another
 *     author read and removed the feedback on all of the owner's apps (security review portion 92, K-1).
 *   2026-12-26 — feedbackApp reads the owner with appOwnerName (`user:alice`, `alice@this-node`) and the
 *     name with resolveAppFilename (`club` is `club.html`), as the node MCP tools do; the REST route and
 *     the CLI dispatch code path answered NOT_FOUND to those forms (security review portion 75, C1).
 *   2026-12-26 — FeedbackRef.sent: a refusal names the app as the caller sent it (consumer accounts phase 3).
 *   2026-12-16 — An answer to feedback names a writer from another account in the line the giver
 *     receives, and takes a send turn of the writer's account before anything is written (429
 *     RATE_LIMITED past the limit); status lines without an answer stay exempt (security review
 *     portion 23, F-8e29d26495, F-a7e64ca550). The filename rule is app-ref.ts APP_FILENAME_RE (remark 2).
 *   2026-12-16 — A caller outside the build reaches an app's feedback only where the app's audience
 *     admits them and the operator did not hide the app (news.ts appAudienceStanding), with the
 *     missing app's 404; the access code is not asked. An app's token is inside the build only on its
 *     own app: another author's app the owner signed into read every item and handled them (decisions
 *     2026-12-17).
 *   v1.0.0 — 2026-12-12 — Initial (wish-sovelluksen-palautekanava-k-ytt-j-tai-agentti-antaa-palautet).
 */
import { randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage, AppRecord } from '../../storage/interface.js';
import { isExternalPrincipal, isForeignPrincipal, isGEAI, isOwnerInPerson, localAccountName, ownerCoordinate, ownerGhiiOf, resolveIdentity } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { isAnonymousPrincipal } from '../../auth/anonymous-principal.js';
import { scopeIsCovered } from '../../utils/scope-coverage.js';
import { credentialKind } from '../caller-facts.js';
import { emitChange } from '../event-bus.js';
import { windowCounter } from '../ephemeral-claims.js';
import { takeSendTurn, type SendTurn } from '../message-record/send-limit.js';
import { conversationPath } from '../message/address.js';
import { accountOf } from '../app-members/members.js';
import { resolveAppTarget } from '../app-rights/dev-grant.js';
import {
  APP_FILENAME_RE as FILENAME_RE, appNotFoundMessage, appDisplayName as bareName, appFilenameCandidates, appOwnerName, resolveAppFilename,
} from '../app-record/app-ref.js';
import { addRoadmapEntry, removeRoadmapEntry } from './roadmap.js';
import { actsForThisApp, appAudienceStanding } from './news.js';
import { done, refuse, type AppOpCaller, type AppOpOutcome, type AppOpRefusal } from '../app-record/op-outcome.js';
import {
  APP_FEEDBACK_MAX, APP_FEEDBACK_OPEN_PER_ACCOUNT, APP_FEEDBACK_PER_DAY, FEEDBACK_KINDS, FEEDBACK_REPLY_MAX, FEEDBACK_STATUSES,
  FEEDBACK_TEXT_MAX, appFeedbackMode, appFeedbackRecordsOf, changeAppFeedback, isOpen, isStale, liveItems,
  readAppFeedback, type AppFeedbackContext, type AppFeedbackItem, type FeedbackKind, type FeedbackStatus,
} from './feedback.js';
import {
  feedbackPageUrl, feedbackSectionUrl, openingMessage, sendFeedbackOpening, sendFeedbackStatus, statusLineGoesOut, statusMessage,
  type FeedbackStatusLine, type SendingAgent,
} from './feedback-notice.js';
import { mintMessageProvenance } from '../message/provenance.js';
import { ProvenanceScopeError } from '../ai-provenance/provenance.js';
import { parseDeclaredProvenanceInput } from '../ai/provenance-input.js';
import type { DeclaredProvenance } from '../ai-provenance/provenance.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const dailyTurns = windowCounter('app-feedback');

/** The app an operation addresses: `:owner` (`me` for the caller's own) and `:filename`. */
/** The app an item is about. `sent` is its name as the caller wrote it, for a refusal to repeat. */
export interface FeedbackRef { owner: string; filename: string; sent?: string }

/** A caller, or null for somebody who is not signed in (the read answers them the switch only). */
type MaybeCaller = AppOpCaller & { anonymous?: boolean };

function signedIn(caller: MaybeCaller | null | undefined): caller is MaybeCaller {
  return !!caller && !isAnonymousPrincipal(caller);
}

/**
 * The owner account a ref names: `me` or empty is the caller's own. `alice`, `alice@this-node` and
 * `user:alice` all name alice (app-ref.ts appOwnerName), as the node MCP tools read them; another
 * node's identity stays whole and finds no app here. Until 2026-12-26 only the bare name was read,
 * so the CLI and REST answered NOT_FOUND to the forms the node MCP finds (security review portion 75, C1).
 */
function ownerOfRef(caller: MaybeCaller | null | undefined, ref: FeedbackRef): string {
  const named = String(ref.owner ?? '').trim();
  if ((!named || named === 'me') && caller) return localAccountName(caller.owner);
  return appOwnerName(named).toLowerCase();
}

/** Inside the build: the owner, the owner's agents, the app's own token, or a development right at any rung. */
async function insideBuild(storage: Storage, config: AimeatConfig, caller: MaybeCaller | null | undefined, app: AppRecord): Promise<boolean> {
  if (!signedIn(caller) || isForeignPrincipal(caller)) return false;
  // An app's token counts only on its own app, as the news counts it (news.ts actsForThisApp).
  if (!actsForThisApp(caller, `${app.ownerName}/${app.filename}`)) return false;
  const t = await resolveAppTarget(storage, config, {
    callerOwner: localAccountName(caller.owner), requestedOwner: app.ownerName, filename: app.filename, act: 'draft',
  });
  return t.ok;
}

/**
 * May this caller read every item? Inside the build, and holding app:write, the word the handling
 * endpoints ask: an owner in person holds every word, an agent or an app grant only what was ticked.
 * Without the word, a token minted for one unrelated scope would read the givers' words.
 */
function holdsAppWrite(caller: MaybeCaller): boolean {
  return holds(caller, 'app:write');
}

/** Does the caller hold this word? The account holder in person holds every word (isOwnerInPerson). */
function holds(caller: MaybeCaller, word: string): boolean {
  return isOwnerInPerson(caller) || scopeIsCovered(caller.scopes ?? [], word);
}

/**
 * The agent acting for its owner, by the identity it holds (a GAII, never a GEAI), or undefined for the
 * person themselves. Named on the messages it sends in its owner's name, and on the item. With
 * `inNameOf`, only an agent of that person: a status line goes in the app owner's name, and an agent of
 * a builder from another account is not the owner's agent, so it is not named as one.
 */
function actingAgent(caller: MaybeCaller, nodeId: string, inNameOf?: string): SendingAgent | undefined {
  const principal = resolveIdentity(caller, nodeId);
  if (!isExternalPrincipal(principal) || isGEAI(principal)) return undefined;
  if (inNameOf && ownerGhiiOf(principal) !== inNameOf) return undefined;
  return agentOf(principal);
}

/** The app, or 400 for a name that is not one and 404 for an app that is not there or not shown to this caller. */
async function feedbackApp(
  storage: Storage, config: AimeatConfig, caller: MaybeCaller | null | undefined, ref: FeedbackRef,
): Promise<{ ok: true; app: AppRecord; appId: string; inside: boolean } | AppOpRefusal> {
  if (!FILENAME_RE.test(String(ref.filename ?? ''))) return refuse(400, 'INVALID_INPUT', 'Invalid filename.');
  const owner = ownerOfRef(caller, ref);
  // `club` names `club.html` (app-ref.ts, THE RULE). The path middleware resolves the name only for an
  // owner segment it can read as an account, so `user:alice/club` reaches here unresolved.
  const filename = owner ? await resolveAppFilename(storage, { ownerName: owner }, ref.filename) : ref.filename;
  const app = owner ? await storage.getAppByOwnerName(owner, filename) : null;
  if (!app) return refuse(404, 'NOT_FOUND', appNotFoundMessage(ref.sent ?? ref.filename));
  const inside = await insideBuild(storage, config, caller, app);
  if (!inside) {
    // Outside the build: not on a parked app, and only where the hide and the app's audience admit the
    // caller (news.ts appAudienceStanding), with the missing app's 404. The access code is not asked.
    if (app.parked) return refuse(404, 'NOT_FOUND', appNotFoundMessage(ref.sent ?? ref.filename));
    const standing = await appAudienceStanding(storage, config, signedIn(caller) ? caller : null, app);
    if (!standing.follow) return refuse(404, 'NOT_FOUND', appNotFoundMessage(ref.sent ?? ref.filename));
  }
  return { ok: true, app, appId: `${app.ownerName}/${app.filename}`, inside };
}

/** One item as an answer reads it. */
export function feedbackItemView(item: AppFeedbackItem, now = Date.now()): Record<string, unknown> {
  return {
    id: item.id, kind: item.kind, text: item.text,
    by: item.by, by_account: localAccountName(item.by), ...(item.viaAgent ? { via_agent: item.viaAgent } : {}),
    at: item.at, status: item.status, status_at: item.statusAt, open: isOpen(item), stale: isStale(item, now),
    ...(item.reply ? { reply: item.reply } : {}),
    ...(item.fixedVersion !== undefined ? { fixed_version: item.fixedVersion } : {}),
    ...(item.fixPending ? { fix_pending: true } : {}),
    ...(item.duplicateOf ? { duplicate_of: item.duplicateOf } : {}),
    ...(item.roadmapEntryId ? { roadmap_entry_id: item.roadmapEntryId } : {}),
    ...(item.context ? { context: item.context } : {}),
    ...(item.conversationId ? { conversation_id: item.conversationId, thread: conversationPath(item.conversationId) } : {}),
  };
}

function counts(items: AppFeedbackItem[], now: number) {
  return {
    total: items.length,
    open: items.filter(isOpen).length,
    new: items.filter(i => i.status === 'new').length,
    stale: items.filter(i => isStale(i, now)).length,
  };
}

/** GET .../feedback: the switch for anybody, every item for the build, a giver's own items for them. */
export async function readFeedbackFor(
  storage: Storage, config: AimeatConfig, caller: MaybeCaller | null | undefined, ref: FeedbackRef, query: { status?: unknown; mine?: unknown } = {},
): Promise<AppOpOutcome> {
  const found = await feedbackApp(storage, config, caller, ref);
  if (!found.ok) return found;
  const { app, appId } = found;
  const inside = found.inside && signedIn(caller) && holdsAppWrite(caller);
  const mode = appFeedbackMode(app.manifest);
  const now = Date.now();
  const all = liveItems(await readAppFeedback(storage, appId), now);
  const me = signedIn(caller) && !isForeignPrincipal(caller) ? ownerCoordinate(caller, config.nodeId) : null;
  // `mine`: only what this caller gave, whoever they are (the feedback page lists a person's own).
  const mineOnly = query.mine === true || query.mine === '1' || query.mine === 'true';
  let items = inside && !mineOnly ? all : me ? all.filter(i => i.by === me) : [];
  const status = typeof query.status === 'string' ? query.status : '';
  if (status === 'open') items = items.filter(isOpen);
  else if ((FEEDBACK_STATUSES as readonly string[]).includes(status)) items = items.filter(i => i.status === status);
  return done({
    app: appId, name: app.manifest?.name?.trim() || bareName(app.filename), app_version: app.versionNumber, mode,
    takes_feedback: mode !== 'off', signed_in: signedIn(caller), inside_the_build: inside,
    items: items.map(i => feedbackItemView(i, now)),
    ...(inside ? { counts: counts(all, now), section: feedbackSectionUrl(config, app) } : {}),
    feedback_page: feedbackPageUrl(config, app),
    meaning: mode === 'off'
      ? 'This app takes no feedback: its owner has not turned feedback on.'
      : inside
        ? 'Every item people have given on this app. Each one travels in a Messages thread between the person and the owner; changing its status tells the person.'
        : 'This app takes feedback from signed-in people. Your own items are listed with what the author did with them.',
  });
}

/** The context the page or the agent sent, bounded; anything else is dropped. */
function parseContext(raw: unknown): AppFeedbackContext | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const str = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);
  const ctx: AppFeedbackContext = {};
  if (Number.isInteger(r.version) && (r.version as number) > 0) ctx.version = r.version as number;
  const view = str(r.view, 300); if (view) ctx.view = view;
  const lang = str(r.lang, 20); if (lang) ctx.lang = lang;
  const browser = str(r.browser, 300); if (browser) ctx.browser = browser;
  return Object.keys(ctx).length ? ctx : undefined;
}

/** The agent behind a GAII, as a message names it. */
function agentOf(gaii: string): SendingAgent {
  return { gaii, name: gaii.split('#')[0] };
}

/**
 * The provenance record of a message body, minted and held as a direct message's is
 * (services/message/provenance.ts): declared when the caller said how the words were made, observed
 * otherwise. A declaration without provenance:write is refused here, before anything is written.
 */
async function mintFor(
  storage: Storage, config: AimeatConfig, caller: MaybeCaller, body: string,
  declared: DeclaredProvenance | undefined, declaredId: unknown, pipeline: string,
): Promise<{ ok: true; id: string | undefined; store: () => Promise<void> } | { ok: false; refusal: AppOpRefusal }> {
  try {
    const prov = await mintMessageProvenance({ storage, config }, {
      principal: resolveIdentity(caller, config.nodeId), scopes: caller.scopes, body,
      declaredId: typeof declaredId === 'string' && declaredId ? declaredId : undefined, declared, pipeline,
    });
    return { ok: true, id: prov.id, store: prov.store };
  } catch (e) {
    if (e instanceof ProvenanceScopeError) return { ok: false, refusal: refuse(403, e.code, e.message) };
    throw e;
  }
}

/** POST .../feedback: give feedback. Answers 201 with the item and the thread it travels in. */
export async function sendFeedbackFor(
  storage: Storage, config: AimeatConfig, caller: MaybeCaller | null | undefined, ref: FeedbackRef, rawBody: unknown,
): Promise<AppOpOutcome> {
  if (!signedIn(caller)) return refuse(401, 'SIGN_IN_REQUIRED', 'Sign in to give feedback: the author answers you in your Messages.');
  if (isForeignPrincipal(caller)) {
    return refuse(403, 'SIGN_IN_HERE', 'Feedback is given with an account on this node, so the author\'s answer reaches you. Sign in here to give it.');
  }
  const found = await feedbackApp(storage, config, caller, ref);
  if (!found.ok) return found;
  const { app, appId } = found;
  if (appFeedbackMode(app.manifest) === 'off') {
    return refuse(403, 'FEEDBACK_OFF', 'This app takes no feedback: its owner has not turned feedback on.');
  }
  const giver = ownerCoordinate(caller, config.nodeId);
  if (localAccountName(giver) === app.ownerName.toLowerCase()) {
    return refuse(400, 'OWN_APP', 'This is your own app. Write what you mean to do on its roadmap instead.');
  }
  const body = (rawBody ?? {}) as Record<string, unknown>;
  const kind = body.kind === undefined ? 'bug' : body.kind;
  if (typeof kind !== 'string' || !(FEEDBACK_KINDS as readonly string[]).includes(kind)) {
    return refuse(400, 'INVALID_INPUT', `kind is one of ${FEEDBACK_KINDS.join(', ')}.`);
  }
  const text = typeof body.text === 'string' ? body.text.trim() : '';
  if (text.length < 3) return refuse(400, 'INVALID_INPUT', 'text is the feedback in your own words, at least three characters.');
  if (text.length > FEEDBACK_TEXT_MAX) return refuse(400, 'INVALID_INPUT', `text is at most ${FEEDBACK_TEXT_MAX} characters.`);
  const context = parseContext(body.context);
  const declared = parseDeclaredProvenanceInput(body.ai_provenance);
  if (!declared.ok) return refuse(400, 'INVALID_INPUT', `ai_provenance: ${declared.violations.map(v => `${v.path} ${v.message}`).join('; ')}`);

  /** The refusal of one more item beside these: the giver's own limit first, then the app's. */
  const noRoom = (items: AppFeedbackItem[]): AppOpRefusal | null => {
    const open = items.filter(isOpen);
    if (open.filter(i => i.by === giver).length >= APP_FEEDBACK_OPEN_PER_ACCOUNT) {
      return refuse(409, 'FEEDBACK_LIMIT_REACHED',
        `You already have ${APP_FEEDBACK_OPEN_PER_ACCOUNT} open feedback items on this app. Wait until the author has handled some, or withdraw one of yours.`);
    }
    // A closed item leaves for a new one (changeAppFeedback); open ones all wait for the author.
    return open.length >= APP_FEEDBACK_MAX
      ? refuse(409, 'FEEDBACK_FULL', `This app's feedback list is full: ${APP_FEEDBACK_MAX} items wait for its author. Your feedback was not saved. Send it again when the author has handled some.`)
      : null;
  };
  const full = noRoom(liveItems(await readAppFeedback(storage, appId)));
  if (full) return full;

  const turn = await dailyTurns.bump(giver, { windowMs: DAY_MS });
  if (turn.count > APP_FEEDBACK_PER_DAY) {
    return refuse(429, 'FEEDBACK_DAILY_LIMIT', `You have given ${APP_FEEDBACK_PER_DAY} feedback items in 24 hours, the most one member may give. Give more after ${new Date(turn.expiresAt).toISOString()}.`);
  }
  const send = takeSendTurn(giver);
  if (!send.ok) return refuse(429, send.code, send.message, { retry_after_sec: send.retryAfterSec });

  const at = new Date().toISOString();
  const agent = actingAgent(caller, config.nodeId);
  const item: AppFeedbackItem = {
    id: `fb-${randomUUID().replace(/-/g, '').slice(0, 10)}`,
    kind: kind as FeedbackKind, text, by: giver,
    ...(agent ? { viaAgent: agent.gaii } : {}),
    at, status: 'new', statusAt: at,
    ...(context ? { context } : {}),
    conversationId: randomUUID(),
  };
  // The message is composed, and its provenance minted (held, stored once the send lands), before the
  // item is written: a declaration the caller may not make is refused with nothing stored.
  const message = await openingMessage({ storage, config }, { app, item, ownerGhii: app.ownerGaii });
  const prov = await mintFor(storage, config, caller, message.body, declared.declared, body.ai_provenance_id, 'app.feedback.send');
  if (!prov.ok) return prov.refusal;
  try {
    await changeAppFeedback(storage, appId, rec => {
      const refusal = noRoom(rec.items);
      if (refusal) throw Object.assign(new Error('limit'), { refusal });
      rec.items.unshift(item);
    });
  } catch (e) {
    const { refusal } = e as { refusal?: AppOpRefusal };
    if (refusal) return refusal;
    throw e;
  }
  const sent = await sendFeedbackOpening({ storage, config }, {
    item, ownerGhii: app.ownerGaii, conversationId: item.conversationId!, turn: send, message,
    ...(prov.id ? { aiProvenanceId: prov.id } : {}),
    ...(agent ? { agent } : {}),
  });
  if (sent.ok) await prov.store();
  if (!sent.ok) {
    await changeAppFeedback(storage, appId, rec => { rec.items = rec.items.filter(i => i.id !== item.id); });
    return refuse(409, sent.code, sent.reason);
  }
  if (sent.conversationId !== item.conversationId) {
    item.conversationId = sent.conversationId;
    await changeAppFeedback(storage, appId, rec => {
      const i = rec.items.find(x => x.id === item.id);
      if (i) i.conversationId = sent.conversationId;
    });
  }
  emitChange('app-feedback', app.ownerGaii);
  return done({
    app: appId, feedback: feedbackItemView(item), feedback_page: feedbackPageUrl(config, app),
    ...(prov.id ? { ai_provenance_id: prov.id } : {}),
    meaning: 'Sent to the app\'s author. They read it in their Messages, and their answer and every change to it come back to you in the same thread.',
  }, 201);
}

/** The status line a change sends, or null when it sends none. */
function lineFor(before: AppFeedbackItem, after: AppFeedbackItem, replied: boolean): FeedbackStatusLine | null {
  if (before.status !== after.status || before.fixPending !== after.fixPending) {
    if (after.status === 'fixed') return after.fixPending ? 'fixedNext' : 'fixed';
    if (after.status === 'new') return 'reopened';
    return after.status as Exclude<FeedbackStatus, 'fixed' | 'new'>;
  }
  return replied ? 'reply' : null;
}

/** The item the build is handling, after the build test. */
async function handled(
  storage: Storage, config: AimeatConfig, caller: MaybeCaller, ref: FeedbackRef, id: string,
): Promise<{ ok: true; app: AppRecord; appId: string; item: AppFeedbackItem } | AppOpRefusal> {
  const found = await feedbackApp(storage, config, caller, ref);
  if (!found.ok) return found;
  if (!found.inside) return refuse(403, 'FORBIDDEN', 'Only the people who build this app handle its feedback.');
  // The routes admit app:write or social:write (one guard for the path's writing verbs); handling is app:write.
  if (!holds(caller, 'app:write')) return refuse(403, 'SCOPE_DENIED', 'Scope "app:write" required to handle an app\'s feedback.');
  const item = liveItems(await readAppFeedback(storage, found.appId)).find(i => i.id === id);
  if (!item) return refuse(404, 'NOT_FOUND', `No feedback item "${id}" on this app.`);
  return { ok: true, app: found.app, appId: found.appId, item };
}

/**
 * PATCH .../feedback/:id: set the status, answer, or both. `fixed` takes `version`: a published
 * version number, `next` for a fix that is in the draft (the next publish stamps its version and
 * tells the giver), or nothing for the live version.
 */
export async function updateFeedbackFor(
  storage: Storage, config: AimeatConfig, caller: MaybeCaller, ref: FeedbackRef, id: string, rawBody: unknown,
): Promise<AppOpOutcome> {
  const found = await handled(storage, config, caller, ref, id);
  if (!found.ok) return found;
  const { app, appId } = found;
  const body = (rawBody ?? {}) as Record<string, unknown>;
  const status = body.status;
  if (status !== undefined && (typeof status !== 'string' || !(FEEDBACK_STATUSES as readonly string[]).includes(status))) {
    return refuse(400, 'INVALID_INPUT', `status is one of ${FEEDBACK_STATUSES.join(', ')}.`);
  }
  const reply = typeof body.reply === 'string' ? body.reply.trim() : '';
  if (body.reply !== undefined && typeof body.reply !== 'string') return refuse(400, 'INVALID_INPUT', 'reply is text.');
  if (reply.length > FEEDBACK_REPLY_MAX) return refuse(400, 'INVALID_INPUT', `reply is at most ${FEEDBACK_REPLY_MAX} characters.`);
  if (status === undefined && !reply) return refuse(400, 'INVALID_INPUT', 'Send a status, a reply, or both.');
  let version: number | 'next' | undefined;
  if (body.version !== undefined) {
    if (status !== 'fixed') return refuse(400, 'INVALID_INPUT', 'version goes with status fixed.');
    if (body.version === 'next') version = 'next';
    else if (Number.isInteger(body.version) && (body.version as number) >= 1 && (body.version as number) <= app.versionNumber) version = body.version as number;
    else return refuse(400, 'INVALID_INPUT', `version is a published version (1 to ${app.versionNumber}) or "next" for the next publish.`);
  }
  let duplicateOf: string | undefined;
  if (status === 'duplicate') {
    duplicateOf = typeof body.duplicate_of === 'string' ? body.duplicate_of : '';
    if (!duplicateOf || duplicateOf === id) return refuse(400, 'INVALID_INPUT', 'duplicate_of names the other item this one repeats.');
  }

  const principal = resolveIdentity(caller, config.nodeId);
  const by = accountOf(principal);
  // A builder of another account answers in the owner's name, so the line names them (F-8e29d26495).
  const writerAccount = ownerGhiiOf(principal);
  const writer = writerAccount !== app.ownerGaii ? writerAccount : undefined;
  /** The change, applied to one item: the same function for the line composed ahead and the write. */
  const applyTo = (i: AppFeedbackItem): void => {
    if (status !== undefined) {
      i.status = status as FeedbackStatus;
      i.statusAt = new Date().toISOString();
      i.statusBy = by;
      delete i.fixPending; delete i.fixedVersion; delete i.duplicateOf;
      if (status === 'fixed') {
        if (version === 'next') i.fixPending = true;
        else i.fixedVersion = version ?? app.versionNumber;
      }
      if (duplicateOf) i.duplicateOf = duplicateOf;
    }
    if (reply) i.reply = reply;
  };
  // The line the giver gets is composed before the write, and an answer's provenance minted with it,
  // so a declaration the caller may not make is refused with nothing changed.
  const ahead = { ...found.item };
  applyTo(ahead);
  const plannedLine = lineFor(found.item, ahead, !!reply);
  const lineBody = plannedLine
    ? await statusMessage({ storage, config }, { app, item: ahead, line: plannedLine, ...(reply ? { reply } : {}), ...(writer ? { writer } : {}) })
    : undefined;
  let prov: { id: string | undefined; store: () => Promise<void> } | undefined;
  let turn: SendTurn | undefined;
  if (lineBody && reply) {
    const declared = parseDeclaredProvenanceInput(body.ai_provenance);
    if (!declared.ok) return refuse(400, 'INVALID_INPUT', `ai_provenance: ${declared.violations.map(v => `${v.path} ${v.message}`).join('; ')}`);
    // An answer is words a person or their agent writes, so it takes a send turn of the writer's
    // account, the owner's included, before anything is written (feedback-notice.ts; F-a7e64ca550).
    if (statusLineGoesOut(found.item, app.ownerGaii)) {
      const taken = takeSendTurn(writerAccount);
      if (!taken.ok) return refuse(429, taken.code, taken.message, { retry_after_sec: taken.retryAfterSec });
      turn = taken;
    }
    const minted = await mintFor(storage, config, caller, lineBody, declared.declared, body.ai_provenance_id, 'app.feedback.reply');
    if (!minted.ok) return minted.refusal;
    prov = minted;
  }
  let before: AppFeedbackItem | undefined;
  let after: AppFeedbackItem | undefined;
  try {
    await changeAppFeedback(storage, appId, rec => {
      const i = rec.items.find(x => x.id === id);
      if (!i) throw Object.assign(new Error('gone'), { gone: true });
      if (duplicateOf && !rec.items.some(x => x.id === duplicateOf)) throw Object.assign(new Error('dup'), { dup: true });
      before = { ...i };
      applyTo(i);
      after = { ...i };
    });
  } catch (e) {
    if ((e as { gone?: boolean }).gone) return refuse(404, 'NOT_FOUND', `No feedback item "${id}" on this app.`);
    if ((e as { dup?: boolean }).dup) return refuse(400, 'INVALID_INPUT', `duplicate_of: no item "${duplicateOf}" on this app.`);
    throw e;
  }
  // A fix that is published meets the wish it was raised into.
  if (after!.status === 'fixed' && !after!.fixPending && after!.roadmapEntryId) {
    await removeRoadmapEntry(storage, appId, after!.roadmapEntryId);
    emitChange('apps');
  }
  const line = lineFor(before!, after!, !!reply);
  const agent = actingAgent(caller, config.nodeId, app.ownerGaii);
  if (line) {
    // The line composed ahead, unless another write in between changed which line this is.
    const delivered = await sendFeedbackStatus({ storage, config }, {
      app, item: after!, ownerGhii: app.ownerGaii, line, ...(reply ? { reply } : {}), ...(writer ? { writer } : {}),
      ...(line === plannedLine && lineBody ? { body: lineBody, ...(prov?.id ? { aiProvenanceId: prov.id } : {}) } : {}),
      ...(agent ? { agent } : {}),
      ...(turn && reply ? { turn } : {}),
    });
    if (delivered && line === plannedLine) await prov?.store();
  }
  emitChange('app-feedback', app.ownerGaii);
  return done({
    app: appId, feedback: feedbackItemView(after!),
    ...(prov?.id && line === plannedLine ? { ai_provenance_id: prov.id } : {}),
    meaning: line ? 'Changed. The person who gave it was told in your thread with them.' : 'Changed.',
  });
}

/**
 * POST .../feedback/:id/roadmap: raise the item into the app's wish list (the roadmap's wanted half).
 * `what` is the wish in one sentence; without it the item's own words are the wish.
 */
export async function raiseFeedbackFor(
  storage: Storage, config: AimeatConfig, caller: MaybeCaller, ref: FeedbackRef, id: string, rawBody: unknown,
): Promise<AppOpOutcome> {
  const found = await handled(storage, config, caller, ref, id);
  if (!found.ok) return found;
  const { app, appId, item } = found;
  if (item.roadmapEntryId) {
    return refuse(409, 'ALREADY_RAISED', 'This item is already on the app\'s wish list.', { roadmap_entry_id: item.roadmapEntryId });
  }
  const body = (rawBody ?? {}) as Record<string, unknown>;
  if (body.what !== undefined && typeof body.what !== 'string') return refuse(400, 'INVALID_INPUT', 'what is the wish in one sentence.');
  const what = (typeof body.what === 'string' && body.what.trim() ? body.what.trim() : item.text).slice(0, 600);
  let entryId: string;
  try {
    const road = await addRoadmapEntry(storage, { appId, state: 'wanted', what, by: accountOf(resolveIdentity(caller, config.nodeId)) });
    entryId = road.entries[0].id;
  } catch (e) {
    const err = e as Error & { status?: number; code?: string };
    if (err.status === 409) return refuse(409, err.code ?? 'CONFLICT', err.message);
    if (err.message.startsWith('A roadmap entry needs')) return refuse(400, 'INVALID_INPUT', err.message);
    throw e;
  }
  let after: AppFeedbackItem | undefined;
  let raisedBefore: string | undefined;
  await changeAppFeedback(storage, appId, rec => {
    after = undefined; raisedBefore = undefined;
    const i = rec.items.find(x => x.id === id);
    if (!i) return;
    // Asked again on the record being written: two raises at once must not leave a second wish.
    if (i.roadmapEntryId) { raisedBefore = i.roadmapEntryId; return; }
    i.roadmapEntryId = entryId;
    if (i.status === 'new') { i.status = 'read'; i.statusAt = new Date().toISOString(); }
    after = { ...i };
  });
  if (raisedBefore) {
    await removeRoadmapEntry(storage, appId, entryId);
    return refuse(409, 'ALREADY_RAISED', 'This item is already on the app\'s wish list.', { roadmap_entry_id: raisedBefore });
  }
  if (!after) {
    await removeRoadmapEntry(storage, appId, entryId);
    return refuse(404, 'NOT_FOUND', `No feedback item "${id}" on this app.`);
  }
  emitChange('apps');
  emitChange('app-feedback', app.ownerGaii);
  const agentNow = actingAgent(caller, config.nodeId, app.ownerGaii);
  await sendFeedbackStatus({ storage, config }, {
    app, item: after, ownerGhii: app.ownerGaii, line: 'raised',
    ...(agentNow ? { agent: agentNow } : {}),
  });
  return done({
    app: appId, feedback: feedbackItemView(after), roadmap_entry_id: entryId,
    meaning: 'Raised into the app\'s wish list. The person who gave it was told; marking the item fixed later takes the wish off the list.',
  });
}

/** DELETE .../feedback/:id: the giver withdraws their own item, or the owner removes any. */
export async function withdrawFeedbackFor(
  storage: Storage, config: AimeatConfig, caller: MaybeCaller, ref: FeedbackRef, id: string,
): Promise<AppOpOutcome> {
  if (!signedIn(caller)) return refuse(401, 'SIGN_IN_REQUIRED', 'Sign in first.');
  const found = await feedbackApp(storage, config, caller, ref);
  if (!found.ok) return found;
  const { app, appId } = found;
  const me = isForeignPrincipal(caller) ? '' : ownerCoordinate(caller, config.nodeId);
  // The owner's half is the build's, so an app's token has it only on its own app, as in insideBuild. The
  // giver's half stays open to any app that holds social:write for the giver.
  const isOwner = !!me && localAccountName(me) === app.ownerName.toLowerCase() && actsForThisApp(caller, appId);
  const item = liveItems(await readAppFeedback(storage, appId)).find(i => i.id === id);
  if (!item) return refuse(404, 'NOT_FOUND', `No feedback item "${id}" on this app.`);
  if (item.by !== me && !isOwner) return refuse(403, 'FORBIDDEN', 'Only the person who gave it, or the app\'s owner, removes a feedback item.');
  // The giver withdraws with social:write, the word that gave it; the owner with either word the route admits.
  if (!isOwner && !holds(caller, 'social:write')) return refuse(403, 'SCOPE_DENIED', 'Scope "social:write" required to withdraw your feedback.');
  await changeAppFeedback(storage, appId, rec => { rec.items = rec.items.filter(i => i.id !== id); });
  emitChange('app-feedback', app.ownerGaii);
  return done({ app: appId, removed: id, meaning: 'Removed. The Messages thread stays with both of you.' });
}

/**
 * GET /v1/apps/feedback: the feedback on every app of the caller's own, for "has any feedback come
 * in?". `status`: `open` (the default) or `all`; `app` narrows to one filename. An app's token reads the
 * feedback on that app only, as on the app's own endpoint (actsForThisApp).
 */
export async function myAppsFeedbackFor(
  storage: Storage, config: AimeatConfig, caller: MaybeCaller, query: { status?: unknown; app?: unknown } = {},
): Promise<AppOpOutcome> {
  if (!signedIn(caller) || isForeignPrincipal(caller)) return refuse(401, 'SIGN_IN_REQUIRED', 'Sign in on this node first.');
  const account = localAccountName(caller.owner);
  const all = query.status === 'all';
  // The app as a person names it (`club`) or as its file (`club.html`): the one naming rule (app-ref.ts).
  const only = typeof query.app === 'string' && query.app ? appFilenameCandidates(query.app).map(f => f.toLowerCase()) : null;
  const now = Date.now();
  const apps = [];
  let open = 0;
  for (const rec of await appFeedbackRecordsOf(storage, account)) {
    if (!actsForThisApp(caller, rec.appId)) continue;
    const filename = rec.appId.slice(rec.appId.indexOf('/') + 1);
    if (only && !only.includes(filename.toLowerCase())) continue;
    const items = liveItems(rec, now);
    const c = counts(items, now);
    open += c.open;
    const shown = all ? items : items.filter(isOpen);
    if (!shown.length && !all) continue;
    apps.push({
      app: rec.appId, filename, counts: c,
      section: feedbackSectionUrl(config, { ownerName: account, filename }),
      items: shown.map(i => feedbackItemView(i, now)),
    });
  }
  return done({
    apps, open,
    meaning: open
      ? `${open} feedback item${open === 1 ? '' : 's'} on your apps wait for you. Each one is also a thread in your Messages.`
      : credentialKind(caller) === 'app'
        ? 'No open feedback on this app. An app reads the feedback on itself only; the owner and their agents read it on every app.'
        : 'No open feedback on your apps.',
  });
}

/**
 * After a publish: every item marked fixed for the next version gets this version, the wish it was
 * raised into comes off the list, and the giver is told. Never throws into the publish.
 */
export async function stampPendingFixes(
  storage: Storage, config: AimeatConfig, app: Pick<AppRecord, 'ownerGaii' | 'ownerName' | 'filename' | 'versionNumber' | 'manifest'>,
): Promise<number> {
  const appId = `${app.ownerName}/${app.filename}`;
  try {
    const rec = await readAppFeedback(storage, appId);
    if (!rec?.items.some(i => i.fixPending)) return 0;
    const stamped: AppFeedbackItem[] = [];
    await changeAppFeedback(storage, appId, r => {
      stamped.length = 0;
      for (const i of r.items) {
        if (!i.fixPending) continue;
        delete i.fixPending;
        i.fixedVersion = app.versionNumber;
        i.statusAt = new Date().toISOString();
        stamped.push({ ...i });
      }
    });
    for (const item of stamped) {
      if (item.roadmapEntryId) await removeRoadmapEntry(storage, appId, item.roadmapEntryId);
      await sendFeedbackStatus({ storage, config }, { app, item, ownerGhii: app.ownerGaii, line: 'published' });
    }
    if (stamped.length) emitChange('app-feedback', app.ownerGaii);
    return stamped.length;
  } catch (err) {
    // The publish stands: a fix not stamped now is stamped by the next publish, and the log says so.
    logger.warn('stampPendingFixes: the feedback fixed for this version was not stamped', { appId, error: String(err) });
    return 0;
  }
}
