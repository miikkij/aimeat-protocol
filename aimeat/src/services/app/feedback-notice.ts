/**
 * @file src/services/app/feedback-notice.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How app feedback travels between people: as ordinary direct messages in a thread of
 *   its own, so the author reads and answers it where they answer everybody else, and the person who
 *   gave it hears back in the same place (Jouni, 2026-12-12). The node's first feedback channel kept
 *   its reports on a page of their own, and nobody opened them (services/message/alias.ts).
 *
 *   THE OPENING MESSAGE goes in the giver's name to the app's owner, with `kind: 'app-feedback'`: the
 *   feedback in the giver's own words, the kind and what they saw, and the address of the app's
 *   Feedback section. The words the node adds are in the owner's language.
 *
 *   A STATUS LINE goes in the owner's name to the giver, with `kind: 'app-feedback-status'`, in the
 *   giver's language: read, raised into the wish list, fixed (now or in the next version), declined,
 *   a duplicate, or an answer alone. The recipient's ordinary message notice (bell and push) comes
 *   with it, and the e-mail digest of unread notices carries it on to a person who asked for that.
 *
 *   A BUILDER OF ANOTHER ACCOUNT who handles the item is named in the line (`writer`): the line goes
 *   in the owner's name, and without the name the giver read a builder's words as the owner's.
 *
 *   TURNING FEEDBACK ON IS THE AUTHOR'S ACCEPTANCE, so the first-contact gate does not hold the
 *   opening message back. The giver's message counts against their account's send limit, taken by
 *   the caller before anything is written. An answer counts against the account of whoever wrote it,
 *   the owner included: it is words a person or their agent writes, as any message. Only the node's
 *   own status lines (read, fixed, declined and the like, with no answer) are exempt.
 * @structure openingMessage · sendFeedbackOpening · statusMessage · sendFeedbackStatus · FeedbackStatusLine ·
 *   SendingAgent · feedbackPageUrl · feedbackSectionUrl · feedbackMarkFor
 * @usage const sent = await sendFeedbackOpening(deps, { app, item, ownerGhii, turn });
 * @version-history
 *   2026-12-16 — statusMessage names a writer from another account (`writer`), and sendFeedbackStatus
 *     takes the send turn of a line that carries an answer (`turn`); only the node's own status lines
 *     stay exempt (security review portion 23, F-8e29d26495, F-a7e64ca550).
 *   v1.0.0 — 2026-12-12 — Initial (wish-sovelluksen-palautekanava-k-ytt-j-tai-agentti-antaa-palautet).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, AppRecord } from '../../storage/interface.js';
import { sendDirectMessage } from '../message/send.js';
import type { SendLimitMark } from '../message-record/send-limit.js';
import { createT, toLocale } from '../../i18n.js';
import { localAccountName } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { appDisplayName as bareName } from '../app-record/app-ref.js';
import type { Locale } from '../../i18n.js';
import { appFeedbackMode, type AppFeedbackItem } from './feedback.js';

export interface FeedbackNoticeDeps { storage: Storage; config: AimeatConfig }

/** What these lines read of an app. */
export type FeedbackApp = Pick<AppRecord, 'ownerName' | 'filename' | 'manifest'>;

/** The app's name as people know it: its manifest name, else its filename without the extension. */
function nameOf(app: FeedbackApp): string {
  return app.manifest?.name?.trim() || bareName(app.filename).replace(/\.[^.]+$/, '');
}

/** The feedback page of one app, where a person gives feedback and reads what became of theirs. */
export function feedbackPageUrl(config: Pick<AimeatConfig, 'baseUrl'>, app: Pick<AppRecord, 'ownerName' | 'filename'>): string {
  return `${config.baseUrl}/v1/feedback/${encodeURIComponent(app.ownerName)}/${encodeURIComponent(app.filename)}`;
}

/** The app's page in the App Catalog, opened at its Feedback section. */
export function feedbackSectionUrl(config: Pick<AimeatConfig, 'baseUrl'>, app: Pick<AppRecord, 'ownerName' | 'filename'>): string {
  return `${config.baseUrl}/v1/appcat?app=${encodeURIComponent(`${app.ownerName}/${app.filename}`)}&section=feedback`;
}

/**
 * The feedback mark a served app carries (services/app/serve-marks.ts), or undefined: only when the
 * owner set the channel to `on`. `hidden` takes feedback without the mark.
 */
export function feedbackMarkFor(
  config: Pick<AimeatConfig, 'baseUrl'>, app: Pick<AppRecord, 'ownerName' | 'filename' | 'manifest'>, locale: Locale,
): { url: string; locale: Locale } | undefined {
  return appFeedbackMode(app.manifest) === 'on' ? { url: feedbackPageUrl(config, app), locale } : undefined;
}

/** The language a person reads the node's words in. */
async function wordsFor(storage: Storage, ghii: string) {
  const g = await storage.getGHIIByOwner(localAccountName(ghii));
  return createT(toLocale(g?.locale));
}

/**
 * The opening message: the subject and the body, in the owner's language. Composed before the item
 * is written, so the provenance record of exactly these bytes is minted, and any refusal it makes is
 * made, before anything is stored.
 */
export async function openingMessage(deps: FeedbackNoticeDeps, input: {
  app: FeedbackApp; item: AppFeedbackItem; ownerGhii: string;
}): Promise<{ subject: string; body: string }> {
  const t = await wordsFor(deps.storage, input.ownerGhii);
  const name = nameOf(input.app);
  const kind = t(`appFeedback.kind.${input.item.kind}`);
  const ctx = input.item.context;
  const seen = [
    ctx?.version !== undefined ? t('appFeedback.msg.version', { version: ctx.version }) : '',
    ctx?.view ? t('appFeedback.msg.view', { view: ctx.view }) : '',
    ctx?.lang ? t('appFeedback.msg.lang', { lang: ctx.lang }) : '',
    ctx?.browser ? t('appFeedback.msg.browser', { browser: ctx.browser }) : '',
  ].filter(Boolean);
  const body = [
    t('appFeedback.msg.opening', { app: name, kind }),
    input.item.text,
    ...(seen.length ? [seen.join(' · ')] : []),
    t('appFeedback.msg.handle', { url: feedbackSectionUrl(deps.config, input.app) }),
  ].join('\n\n');
  return { subject: t('appFeedback.msg.subject', { app: name, kind }), body };
}

/** The agent that sends a message in its owner's name, recorded on both copies (DirectMessageRecord.sentByAgent). */
export interface SendingAgent { gaii: string; name: string }

/**
 * Open the thread: the feedback, from the giver to the app's owner. `conversationId` is the fresh id
 * the item already carries. Answers the thread id, or the reason it was not delivered.
 */
export async function sendFeedbackOpening(deps: FeedbackNoticeDeps, input: {
  item: AppFeedbackItem;
  ownerGhii: string;
  conversationId: string;
  turn: SendLimitMark;
  message: { subject: string; body: string };
  aiProvenanceId?: string;
  agent?: SendingAgent;
}): Promise<{ ok: true; conversationId: string } | { ok: false; code: string; reason: string }> {
  const sent = await sendDirectMessage({ storage: deps.storage, config: deps.config, peers: new Map() }, {
    senderGhii: input.item.by, recipientGhii: input.ownerGhii,
    subject: input.message.subject, body: input.message.body, conversationId: input.conversationId,
    kind: 'app-feedback', skipContactGate: true, sendLimit: input.turn,
    ...(input.aiProvenanceId ? { aiProvenanceId: input.aiProvenanceId } : {}),
    ...(input.agent ? { sentByAgent: input.agent.gaii, sentByAgentName: input.agent.name, actingGaii: input.agent.gaii } : {}),
  });
  if (!sent.ok) return { ok: false, code: sent.code, reason: sent.reason ?? 'The feedback could not be delivered to the app\'s owner.' };
  return { ok: true, conversationId: sent.message.conversationId };
}

/** The status lines the node writes; each is a locale key under appFeedback.msg.status. */
export type FeedbackStatusLine = 'read' | 'working' | 'raised' | 'fixed' | 'fixedNext' | 'published'
  | 'declined' | 'duplicate' | 'reopened' | 'reply';

/**
 * A status line's body, in the giver's language: the node's line, the author's answer, who wrote it
 * when that is not the owner's account (`writer`, the writer's account GHII), the page.
 */
export async function statusMessage(deps: FeedbackNoticeDeps, input: {
  app: FeedbackApp; item: AppFeedbackItem; line: FeedbackStatusLine; reply?: string; writer?: string;
}): Promise<string> {
  const t = await wordsFor(deps.storage, input.item.by);
  const vars = { app: nameOf(input.app), version: input.item.fixedVersion ?? '', url: feedbackPageUrl(deps.config, input.app) };
  const parts = [t(`appFeedback.msg.status.${input.line}`, vars)];
  if (input.reply) parts.push(input.reply);
  if (input.writer) parts.push(t('appFeedback.msg.writtenBy', { ...vars, who: input.writer }));
  parts.push(t('appFeedback.msg.follow', vars));
  return parts.join('\n\n');
}

/** Does a status line to this item reach anybody? Not without a thread, and not to the owner's own item. */
export function statusLineGoesOut(item: Pick<AppFeedbackItem, 'conversationId' | 'by'>, ownerGhii: string): boolean {
  return !!item.conversationId && item.by !== ownerGhii;
}

/**
 * A line from the app's owner to the giver, in the item's thread: `body` from statusMessage, or the
 * line composed here. An agent that handled the item is named on the message. `turn` is the send turn
 * the caller took for a line that carries an answer; without one the line is the node's own and
 * exempt. Never throws: the record is already written, and a thread that cannot take the line (the
 * giver's account is gone) leaves it. Answers whether the line was delivered.
 */
export async function sendFeedbackStatus(deps: FeedbackNoticeDeps, input: {
  app: FeedbackApp;
  item: AppFeedbackItem;
  ownerGhii: string;
  line: FeedbackStatusLine;
  reply?: string;
  writer?: string;
  body?: string;
  aiProvenanceId?: string;
  agent?: SendingAgent;
  turn?: SendLimitMark;
}): Promise<boolean> {
  if (!statusLineGoesOut(input.item, input.ownerGhii)) return false;
  try {
    const body = input.body ?? await statusMessage(deps, input);
    const sent = await sendDirectMessage({ storage: deps.storage, config: deps.config, peers: new Map() }, {
      senderGhii: input.ownerGhii, recipientGhii: input.item.by, body,
      conversationId: input.item.conversationId, kind: 'app-feedback-status', skipContactGate: true, sendLimit: input.turn ?? 'exempt',
      ...(input.aiProvenanceId ? { aiProvenanceId: input.aiProvenanceId } : {}),
      ...(input.agent ? { sentByAgent: input.agent.gaii, sentByAgentName: input.agent.name, actingGaii: input.agent.gaii } : {}),
    });
    return sent.ok;
  } catch (err) {
    // The status is on the record, which the giver also reads on the feedback page; the line is a courtesy.
    logger.warn('sendFeedbackStatus: the line did not reach the giver', { conversationId: input.item.conversationId, error: String(err) });
    return false;
  }
}
