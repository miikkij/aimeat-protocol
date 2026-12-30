/**
 * @file notify.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description In-app notification inbox — server-side creation of notification records. A
 *   notification is a small memory record stored under the RECIPIENT's identity (so they read it
 *   via the owner-scoped memory path / the /v1/notifications route). Events (e.g. a workspace
 *   access request, an approval) call `notify()` to drop a message in someone's inbox; the
 *   recipient's header bell shows the unread count and lists them. Auto-expire after 90 days.
 *   When the recipient has a web-push subscription, the same notification is also delivered as a
 *   browser push (best-effort) whose click deep-links to the same target as the bell entry.
 * @structure
 *   - notify(storage, recipientGhii, { type, title, body?, link?, actions? })
 *   - dismissConversationNotifications(storage, recipientGhii, conversationId) — delete the bell
 *     notifications deep-linking to a conversation once its owner has read that thread
 *   - setNotifyPushService(push) — wired once at boot so notify() can bridge to web push
 *   - notifLinkToUrl(link) — bell link vocabulary ('/v1/profile#inbox/<id>') → openable URL
 *   - NotifAction — an inline action a notification carries (reply | api | navigate), rendered as a
 *     button in the header bell. SECURITY: 'reply'/'api' actions execute with the RECIPIENT's own
 *     authority when they click, so they may ONLY be set by trusted server-side emit code — never
 *     derived from a principal's input. The public POST /v1/notifications route rejects them, and no
 *     memory door writes a `notif.` record at all (utils/reserved-keys.ts SERVER_WRITTEN_KEY_PREFIXES).
 *   - isSafeNotifActionEndpoint(path) — where an `api` button may point: a door of this node's API
 *   - servableNotifActions(actions, where) — the buttons a page may be handed; notify() stores only
 *     these and GET /v1/notifications serves only these
 * @usage import { notify } from '../services/notify.js';
 *   await notify(storage, `${creatorOwner}@${nodeId}`, { type: 'workspace_access_request', title, link });
 * @version-history
 *   2026-12-30 — The title and the body are cut between characters, never inside an emoji (cutText).
 *   2026-12-30 — `readFirst`: a notice that shows only the start of what its buttons decide is pushed
 *     without buttons (security review portion 98).
 *   2026-12-29 — NotifyResult.key: the key of the stored notice.
 *   2026-12-26 — `sentFor`: a notice the node writes for a person who sends it to others counts in that
 *     person's limit (F-fab6846dd5).
 *   2026-12-26 — `wordsBy`: a notice that repeats another account's words says so on its record, so an AI
 *     that reads it gets their risk marks (security review portion 80).
 *   2026-12-24 — `accountSince` is asked again after the write, so a notice stored beside the erasure of
 *     its recipient does not stay (security review portion 51).
 *   2026-12-23 — `accountSince`: a notice about something in progress goes only to the account that was
 *     here when it began, never to the next holder of the name (security review portion 37).
 *   2026-12-22 — `messageId`: the notice of a message names it, so its delete finds the notice (security review portion 32).
 *   2026-12-22 — A sender's notices are limited per person and the kept number is bounded
 *     (notifications/retention.ts; F-a68aeef88b, F-fff3296da0). The push for the notices of a window reads
 *     the settings and the notices again and the window's entry goes when it ends (F-01a0b70562,
 *     F-90282529fa). A sender that writes its own type gets its key in the push tag (F-0038786625)
 *     (security review portion 32).
 *   2026-12-17 — notify() cuts the title to 200 and the body to 10 000 characters, the bounds of
 *     aimeat_notify, before it stores or pushes: an extension's ctx.notify stored any length
 *     (coherence review C5).
 *   2026-11-15 — The dropped-button log line says "an endpoint of this node", not "a door".
 *   2026-11-14 — A notification is written in its recipient's language: notify() resolves the
 *     recipient's locale and stores the title and body from `notiftext.<key>` filled for them, and an
 *     organism named through `i18n.orgVars` by its team name in that language (services/notifications/recipient-words.ts).
 *   2026-11-04 — No per-key loop for a storage without bulkDeleteMemory: it is required on Storage
 *     (codebase analysis 2026-11-03, item D-e).
 *   2026-10-25 -- NotifyInput.ref: the question a notice asks, so the flow that decides it can mark
 *     the notice answered and take its buttons away (services/notification-answers.ts; secaudit2026oct22).
 *   v1.4.0 -- 2026-08-30 -- The owner's settings decide what happens (notification-settings.ts): a
 *     muted sender's notification is dropped before it is written, a sender or group with push off
 *     stays in the bell, quiet hours hold the push (the record is marked `held` and the morning
 *     sweep sends one summary), and one sender pushes at most once per throttle window with the
 *     rest summarised when the window ends. A record now carries its `source` (who sent it) and,
 *     for the node's own kinds, an `i18n` key with variables so the page can say it in the reader's
 *     language. notify() returns what it did instead of nothing.
 *   v1.0.0 -- 2026-06-08 -- Initial: memory-backed notification inbox.
 *   v1.1.0 -- 2026-07-02 -- Bridge bell notifications to web push with deep-link URL translation.
 *   v1.2.0 -- 2026-07-18 -- Inline notification actions (reply/api/navigate); mirror up to two into
 *     the web-push payload so the SW can offer OS-level action buttons.
 *   v1.3.0 -- 2026-07-21 -- dismissConversationNotifications(): reading a DM thread deletes its bell
 *     notifications (delivered #inbox/<id> + request #inbox/req:<id> links) so a seen message stops
 *     lingering in the header bell. Called from POST /v1/messages/conversations/:id/read.
 *   v1.5.0 -- 2026-09-24 -- isSafeNotifActionEndpoint asks isSameOriginPath, so `/\host`, which a
 *     browser reads as `//host`, is not a path of this node here either.
 *   v1.7.0 -- 2026-09-26 -- An `api` button may carry `i18n` (NotifText), so a button that names
 *     something, such as the app it allows, is said in the reader's language like the title.
 *   v1.6.0 -- 2026-09-25 -- An `api` button calls a door of this node's own API or it is not kept.
 *     isSafeNotifActionEndpoint had no caller; it now also asks for /v1/ as the browser resolves it,
 *     and servableNotifActions applies it: notify() stores and pushes only such buttons, and
 *     GET /v1/notifications serves only such buttons from whatever is stored.
 *   v1.8.0 -- 2026-09-26 -- A `navigate` button may carry `i18n` too, such as the workflow refusal's
 *     "Approve again".
 *   v1.8.1 -- 2026-09-26 -- The push recipient's account name comes from localAccountName (utils/gaii.ts), which keeps an identity of another node whole, so it never names the local namesake (secaudit 2026-09, F-1).
 *   v1.9.0 -- 2026-11-10 -- The push says what the bell says: the record's `i18n` key and its
 *     buttons' keys ride along, so push.ts writes the push in the recipient's language, and a
 *     notice from an app, an agent, an extension or an outside app carries its sender's name
 *     (an extension's title was free text with no name in front). The "N more from" summary
 *     is said in the reader's language as well.
 */
import { randomUUID } from 'node:crypto';
import type { Storage } from '../storage/interface.js';
import type { PushService, PushPayload } from './notifications/push.js';
import { logger } from '../utils/logger.js';
import { isSameOriginPath } from '../utils/same-origin-path.js';
import { localAccountName } from '../utils/gaii.js';
import { heldSince } from './account/instance.js';
import { readNotificationSettings, prefsFor, quietState, senderKey, type NotifSource } from './notifications/settings.js';
import { notifWords } from './notifications/recipient-words.js';
import { takeSenderTurn, trimNotices } from './notifications/retention.js';
import type { AccountLimitRefusal } from './account/limits.js';
import { updateMemoryRecord, UNCHANGED } from './record-cas.js';
import { cutText } from '../utils/stored-value.js';

export const NOTIF_PREFIX = 'notif.';
const NOTIF_TTL_HOURS = 24 * 90;   // 90 days
/** How many actions a single notification may carry (bell + web-push button budget). */
export const MAX_NOTIF_ACTIONS = 3;
/** The longest title and body a notification keeps: the bounds aimeat_notify's schema refuses past
 *  (tool-catalog/definitions/agent-messaging.ts). notify() cuts to them, so every sender is held to
 *  one bound, an extension's ctx.notify included (coherence review C5). */
export const MAX_NOTIF_TITLE_CHARS = 200;
export const MAX_NOTIF_BODY_CHARS = 10_000;

/** Visual weight of an action button in the bell (maps to existing btn-* classes). */
export type NotifActionStyle = 'primary' | 'default' | 'danger';

/**
 * An inline action a notification offers. Three kinds:
 *   - 'navigate': deep-link somewhere in the SPA (link-equivalent, carries no new authority).
 *   - 'reply':    open an inline text box in the bell and POST /v1/messages to `to` (DM reply).
 *   - 'api':      call a same-node endpoint (approve/deny/accept/decline) with the clicker's JWT.
 * `id` is a stable slug ('reply' | 'approve' | 'deny' | 'accept' | 'decline' | 'reject' | ...) the
 * frontend uses to localize the button label; `label` is the English fallback.
 */
export type NotifAction =
  | { id: string; label: string; kind: 'navigate'; link: string; style?: NotifActionStyle; i18n?: NotifText }
  | { id: string; label: string; kind: 'reply'; to: string; conversationId?: string; subject?: string; replyTo?: string; style?: NotifActionStyle }
  | { id: string; label: string; kind: 'api'; method: 'POST' | 'PATCH' | 'DELETE'; endpoint: string; body?: Record<string, unknown>; confirm?: boolean; style?: NotifActionStyle; i18n?: NotifText };

/**
 * Words the page says in the reader's language: a locale key under `notiftext.` and its variables.
 * `label`, `title` and `body` stay the English fallback and what a push carries.
 */
export interface NotifText {
  key: string;
  vars?: Record<string, string | number>;
  /** Variables that name an organism, by its id: notify() fills each with the organism's name in the
   *  recipient's language (a team's translated name), and stores the filled value in `vars`. */
  orgVars?: Record<string, string>;
}

/** Where the node's own API lives. Every `api` button the node emits calls a door under it. */
const NODE_API_ROOT = '/v1/';

/**
 * Where an `api` button may point: a door of this node's own API. The owner's browser runs the button
 * with the owner's own session, so this is the one rule, asked by notify() before it stores a button,
 * by GET /v1/notifications before it serves one, and, in the same words, by the page before it runs one
 * (public/js/services/notifications.js isRunnableActionEndpoint).
 *
 * A path of this node as a browser reads one (isSameOriginPath: not '//host', not '/\host', no control
 * character), at most 500 characters, under /v1/, and still under /v1/ once the browser has resolved
 * its dot segments: '/v1/../spa.html' and '/v1/%2e%2e/x' are other pages of this node, not its API.
 */
export function isSafeNotifActionEndpoint(path: unknown): path is string {
  if (!isSameOriginPath(path) || path.length > 500 || !path.startsWith(NODE_API_ROOT)) return false;
  // The origin is a placeholder: only the path the browser would request is read back.
  return new URL(path, 'http://node.invalid').pathname.startsWith(NODE_API_ROOT);
}

/** The kinds of button the page knows. Anything else is run by the bell as an `api` button. */
const ACTION_KINDS = new Set(['navigate', 'reply', 'api']);

/**
 * The buttons of a notification the node may hand to a page: a link, a reply box, and an `api` button
 * whose endpoint passes isSafeNotifActionEndpoint. Any other button is dropped and logged: one of an
 * unknown kind too, because the bell runs every button that is not a reply or a link as an `api` one.
 * `where` names the record in the log line.
 */
export function servableNotifActions(actions: unknown, where: { recipient: string; notif?: string }): NotifAction[] {
  if (!Array.isArray(actions)) return [];
  const kept: NotifAction[] = [];
  for (const raw of actions) {
    const a = (raw && typeof raw === 'object' ? raw : {}) as Partial<NotifAction> & { endpoint?: unknown };
    if (ACTION_KINDS.has(a.kind as string) && (a.kind !== 'api' || isSafeNotifActionEndpoint(a.endpoint))) {
      kept.push(raw as NotifAction);
      continue;
    }
    logger.warn('notifications: a button that does not call an endpoint of this node was dropped', {
      recipient: where.recipient, notif: where.notif, action: typeof a.id === 'string' ? a.id : null,
      kind: typeof a.kind === 'string' ? a.kind : null, endpoint: String(a.endpoint ?? '').slice(0, 200),
    });
  }
  return kept;
}

/** Wired once at boot (routes-loader) so every notify() call can also fire a web push. */
let pushService: PushService | null = null;
export function setNotifyPushService(push: PushService | null): void {
  pushService = push;
}
/** The push service notify() uses, for the sweeps that send on its behalf. */
export function getNotifyPushService(): PushService | null { return pushService; }

/**
 * Delete the recipient's bell notifications that deep-link to a given conversation — called when they
 * open/read that thread, so a message they've now seen stops nagging from the header bell. Matches both
 * the delivered-message link (#inbox/<id>) and the "wants to message you" request link (#inbox/req:<id>).
 * Best-effort: never throws into the caller. Returns the number removed (0 if none / on any error).
 */
export async function dismissConversationNotifications(storage: Storage, recipientGhii: string, conversationId: string): Promise<number> {
  if (!conversationId) return 0;
  try {
    const links = new Set([`/v1/profile#inbox/${conversationId}`, `/v1/profile#inbox/req:${conversationId}`]);
    const mine = await storage.listMemory(recipientGhii, { prefix: NOTIF_PREFIX });
    const refs = mine
      .filter(r => { const v = r.value as { link?: string } | null; return !!v && typeof v.link === 'string' && links.has(v.link); })
      .map(r => ({ ownerGaii: recipientGhii, key: r.key }));
    if (!refs.length) return 0;
    return await storage.bulkDeleteMemory(refs);
  } catch (err) {
    logger.warn('notify: suppressed failure, continuing', { error: String(err) });
    return 0;
  }
}

export interface NotifyInput {
  /** Machine type, e.g. 'workspace_access_request' | 'workspace_access_approved'. */
  type: string;
  /** Short human-readable title shown in the bell. */
  title: string;
  /** Optional longer body / context. */
  body?: string;
  /** Optional in-app link the notification deep-links to (e.g. '/v1/profile#organisms'). */
  link?: string;
  /**
   * Optional inline actions (reply / api / navigate) rendered as buttons in the bell. Trusted-only:
   * only server-side emit code sets these — see the SECURITY note in the file header. Capped at
   * MAX_NOTIF_ACTIONS; anything beyond is dropped.
   */
  actions?: NotifAction[];
  /** Who sent it. Absent means the node itself. */
  source?: NotifSource;
  /**
   * The person (GHII) who has the node send this to somebody else, such as an organism's report. The
   * notice counts in that person's limit for the recipient (notifications/retention.ts); its words name
   * them, and the recipient's settings are the ones of the node's own notices, as before.
   */
  sentFor?: string;
  /** For the node's own kinds: the locale key (under `notiftext.`) and its variables, so the page
   *  and the bell can say the title and body in the reader's language. `title`/`body` stay as the
   *  English fallback and as what the push carries. */
  i18n?: NotifText;
  /**
   * The question this notice asks, when it carries buttons that decide one (`publish-request:<id>`):
   * the flow that decides it marks every notice with this ref answered (services/notifications/answers.ts).
   */
  ref?: string;
  /**
   * Whose words this notice repeats in its title or body: the account that wrote the title, the name, the
   * reason or the message, in any identity form, or null when no account here did. An AI that reads the
   * notice gets the risk marks of such words when the writer is not the recipient (notifications/withheld.ts
   * wordsOfOthers). Only that fact is stored, never the account: the notice stays after an erasure of the
   * writer. Left out, the notice is about the recipient's own things.
   */
  wordsBy?: string | null;
  /** The message this notice tells about: deleting the message removes the notice (direct-message-delete.ts). */
  messageId?: string;
  /**
   * The words hold only the start of what the buttons decide: the push carries no buttons, so its press
   * opens the notice, where the person can read the whole of it. The bell and the page keep the buttons.
   */
  readFirst?: boolean;
  /**
   * The recipient's name came from another person's input: write nothing when this node has no such
   * account, so that no notice waits for whoever registers the name later (F-ccac36c162).
   */
  existingAccountOnly?: boolean;
  /**
   * When what the notice is about began (an invitation sent, a request made): nothing is written unless the
   * account that holds the recipient's name was registered by then. An account can be erased while the act
   * runs, and the next holder of its name must not read it. Asked last, right before the write, and a failed
   * read stores nothing, like every failure here. Asked once more after the write, and a notice written
   * beside the erasure is removed again.
   */
  accountSince?: string | null;
}

export interface NotifyResult {
  stored: boolean; pushed: boolean; held: boolean; muted: boolean;
  /** The stored notice's memory key, for a sender that looks at it later (workspace-follow/notices.ts). */
  key?: string;
  /** The sender is past its limit for this person (notifications/retention.ts): nothing was stored. */
  limited?: AccountLimitRefusal;
}

/** The notices of one window whose keys are kept; the ones before them count in the number only. */
const FOLDED_KEYS_KEPT = 50;

interface PushWindow { at: number; folded: number; keys: string[]; timer: NodeJS.Timeout }

/**
 * One push per sender per window, in-process: when the last push went and which notices were folded
 * since. An entry lives as long as its window: the timer removes it when nothing was folded.
 */
const throttle = new Map<string, PushWindow>();
/** How many windows are open, for the test that they close. */
export const openPushWindows = (): number => throttle.size;

function openWindow(storage: Storage, recipientGhii: string, source: NotifSource, tkey: string, windowMs: number): void {
  const timer = setTimeout(() => {
    const w = throttle.get(tkey);
    throttle.delete(tkey);
    if (!w || w.folded <= 0) return;
    openWindow(storage, recipientGhii, source, tkey, windowMs);
    void pushFolded(storage, recipientGhii, source, w)
      .then(pushed => {
        const next = throttle.get(tkey);
        if (!pushed && next && !next.folded) { clearTimeout(next.timer); throttle.delete(tkey); }
      })
      .catch(err => { logger.warn('notify: summary push is best-effort', { error: String(err) }); });
  }, windowMs);
  timer.unref?.();
  throttle.set(tkey, { at: Date.now(), folded: 0, keys: [], timer });
}

interface StoredNotice { title: string; type: string; link?: string; read?: boolean; answered?: unknown; held?: boolean; i18n?: NotifText }

/**
 * The push for what one sender sent inside a window. The settings and the notices are read NOW: a
 * sender muted or switched to the bell since, and a notice read, answered or removed since, does not
 * reach the lock screen, and inside quiet hours the notices are marked `held` for the morning push.
 * Answers whether anything was left to push.
 */
async function pushFolded(storage: Storage, recipientGhii: string, source: NotifSource, w: PushWindow): Promise<boolean> {
  if (!pushService?.enabled) return false;
  const settings = await readNotificationSettings(storage, recipientGhii);
  const waiting = (n: StoredNotice | null | undefined): n is StoredNotice => !!n && !n.read && !n.answered;
  const due: StoredNotice[] = [];
  for (const key of w.keys) {
    const n = (await storage.getMemory(recipientGhii, key))?.value as StoredNotice | undefined;
    if (!waiting(n)) continue;
    const prefs = prefsFor(settings, source, n.type);
    if (prefs.muted || !prefs.push) continue;
    if (!quietState(settings, n.type, source).quiet) { due.push(n); continue; }
    await updateMemoryRecord(storage, recipientGhii, key, rec => {
      const v = rec?.value as StoredNotice | undefined;
      return waiting(v) ? { value: { ...v, held: true } } : UNCHANGED;
    });
  }
  const last = due.at(-1);
  if (!last) return false;
  const n = due.length + (w.folded - w.keys.length);
  const said = last.i18n ? { key: `${last.i18n.key}.title`, vars: last.i18n.vars } : undefined;
  await pushService.sendNotification(localAccountName(recipientGhii), n === 1 ? {
    title: last.title,
    body: '',
    url: notifLinkToUrl(last.link),
    tag: `notif:${senderKey(source)}`,
    ...(said ? { i18n: { title: said } } : {}),
    from: pushSenderName(source),
  } : {
    // The summary names its sender in its own words, so it takes no `from` in front.
    title: `${n} more from ${source.name}`,
    body: last.title,
    url: '/v1/profile?tab=notifications',
    tag: `notif:${senderKey(source)}`,
    i18n: { title: { key: 'push_more.title', vars: { count: n, sender: source.name } }, body: said },
  });
  return true;
}

/** A record's words as the push carries them: `notiftext.<key>.title` and `.body`, as the bell reads them. */
export function notifPushText(i18n: NotifText | undefined): PushPayload['i18n'] {
  if (!i18n) return undefined;
  return { title: { key: `${i18n.key}.title`, vars: i18n.vars }, body: { key: `${i18n.key}.body`, vars: i18n.vars } };
}

/** The name a push puts before its title: anyone but the node itself and the owner writing to themselves. */
export function pushSenderName(source: NotifSource): string | undefined {
  return source.kind === 'aimeat' || source.kind === 'owner' ? undefined : source.name;
}

/**
 * Translate a bell-vocabulary link into a URL that opens correctly from a cold start (push
 * notification click, new window). The bell's '/v1/profile#<tab>[/<rest>]' hash form only works
 * through the SPA's client-side translation, so it becomes '?tab=' (which profile.js reads on
 * mount) while keeping the hash so an open SPA can still resolve the thread/detail part.
 */
export function notifLinkToUrl(link?: string): string {
  if (!link) return '/v1/profile';
  const m = /^\/v1\/profile#([a-z]+)(?:\/(.+))?$/i.exec(link);
  if (!m) return link;
  const tabId = m[1].toLowerCase() === 'inbox' ? 'messages' : m[1];
  return `/v1/profile?tab=${encodeURIComponent(tabId)}#${m[1]}${m[2] ? `/${m[2]}` : ''}`;
}

/**
 * Drop a notification into a recipient's inbox. `recipientGhii` is the owner GHII (owner@node).
 * Best-effort: never throws into the caller — a notification failure must not fail the action that
 * triggered it. Also mirrors the notification to the recipient's web-push subscription (if any);
 * the push click opens the same deep link as the bell entry.
 */
export async function notify(storage: Storage, recipientGhii: string, given: NotifyInput): Promise<NotifyResult> {
  let input: NotifyInput = given;
  const result: NotifyResult = { stored: false, pushed: false, held: false, muted: false };
  try {
    if (input.existingAccountOnly && !await storage.getGHII(recipientGhii)) return result;
    const source: NotifSource = input.source ?? { kind: 'aimeat', name: 'AIMEAT' };
    const settings = await readNotificationSettings(storage, recipientGhii);
    const prefs = prefsFor(settings, source, input.type);
    if (prefs.muted) {
      // The owner said "nothing from this one". Refuse before you write: a muted notification is
      // not stored and not pushed, and the sender is told nothing beyond `muted: true`.
      result.muted = true;
      return result;
    }
    const turn = await takeSenderTurn(recipientGhii, source, input.sentFor);
    if (!turn.ok) {
      result.limited = turn;
      return result;
    }
    // The words in the recipient's own language, decided now (services/notifications/recipient-words.ts): what is stored,
    // shown in the bell and pushed is what this person reads.
    const words = await notifWords(storage, recipientGhii, input.i18n, { title: input.title, body: input.body ?? '' });
    // Cut, not refused: a sender that writes long text keeps working, and what is stored and pushed
    // stays a bell line and a few lines of detail.
    input = {
      ...input, title: cutText(String(words.title ?? ''), MAX_NOTIF_TITLE_CHARS), body: cutText(String(words.body ?? ''), MAX_NOTIF_BODY_CHARS),
      ...(words.i18n ? { i18n: words.i18n } : {}),
    };
    const id = randomUUID();
    const now = new Date().toISOString();
    // The same rule the route serves by, applied before anything is stored or pushed: a button the
    // page would refuse to run is never written, and never rides a push to the lock screen.
    const actions = servableNotifActions(input.actions, { recipient: recipientGhii, notif: id }).slice(0, MAX_NOTIF_ACTIONS);
    const wantPush = !!pushService?.enabled && prefs.push;
    const quiet = wantPush && quietState(settings, input.type, source).quiet;
    result.held = quiet;
    // Key sorts lexically by time; the route sorts newest-first explicitly anyway.
    const key = `${NOTIF_PREFIX}${now}.${id.slice(0, 8)}`;
    if (input.accountSince !== undefined && !await heldSince(storage, recipientGhii, input.accountSince)) return { ...result, held: false };
    await storage.setMemory({
      key,
      ownerGaii: recipientGhii,
      value: {
        id, type: input.type, title: input.title, body: input.body ?? '', link: input.link ?? '', actions, read: false, createdAt: now,
        source, ...(input.i18n ? { i18n: input.i18n } : {}), ...(quiet ? { held: true } : {}), ...(input.ref ? { ref: input.ref } : {}), ...(input.messageId ? { messageId: input.messageId } : {}),
        ...(input.wordsBy !== undefined && (input.wordsBy === null || localAccountName(input.wordsBy) !== localAccountName(recipientGhii)) ? { others_words: true } : {}),
      },
      visibility: 'private',
      tags: ['notif'],
      ttlHours: NOTIF_TTL_HOURS,
      version: 1,
      createdAt: now,
      updatedAt: now,
    });
    // An erasure that committed between the question and the write did not see this notice: it goes here.
    if (input.accountSince !== undefined && !await heldSince(storage, recipientGhii, input.accountSince)) {
      await storage.deleteMemorySubtree(recipientGhii, key);
      return { ...result, held: false };
    }
    result.stored = true;
    result.key = key;
    await trimNotices(storage, recipientGhii, NOTIF_PREFIX);
    if (!wantPush || quiet) return result;

    // One push per sender per window. The first goes at once; the ones that follow inside the
    // window are counted, and when it ends a single push says how many there were.
    const windowMs = settings.throttleMinutes * 60_000;
    const tkey = `${recipientGhii}|${senderKey(source)}`;
    const slot = throttle.get(tkey);
    if (slot && Date.now() - slot.at < windowMs) {
      slot.folded++;
      slot.keys = [...slot.keys, key].slice(-FOLDED_KEYS_KEPT);
      result.held = true;
      return result;
    }
    // A window that is still open here is longer than the owner's setting now: it keeps its timer.
    if (slot) slot.at = Date.now();
    else if (windowMs > 0) openWindow(storage, recipientGhii, source, tkey, windowMs);
    // Same tag per type ⇒ a newer notification of the same kind replaces the shown one instead
    // of stacking. A sender that writes its own type gets its key in the tag, so it never replaces
    // another sender's. A recipient without a push subscription is a silent no-op inside the service.
    // Mirror up to two actions into the OS-level push (Notification.actions caps low, and a lock
    // screen can't take free text) — the SW turns a button click into a focus + postMessage so the
    // open SPA runs it with the owner's session; data.actions carries the full descriptors.
    result.pushed = true;
    const pushed = input.readFirst ? [] : actions;
    void pushService!.sendNotification(localAccountName(recipientGhii), {
      title: input.title,
      body: input.body ?? '',
      url: notifLinkToUrl(input.link),
      tag: pushSenderName(source) === undefined ? `notif:${input.type}` : `notif:${senderKey(source)}:${input.type}`,
      actions: pushed.slice(0, 2).map(a => ({ action: a.id, title: a.label, ...('i18n' in a && a.i18n ? { i18n: a.i18n } : {}) })),
      data: { notifId: id, actions: pushed },
      // The bell's words in the reader's language, and who it is from (push.ts resolves both).
      i18n: notifPushText(input.i18n),
      from: pushSenderName(source),
      // WHICH APP THIS IS FROM, passed as the app rather than as an icon URL. When the person has
      // installed it and allowed notifications there, this arrives on the app's OWN origin and wears
      // its name and icon on every platform, iOS included, where the icon inside a payload is
      // ignored. It is read from `source`, which the node resolves, and never from the caller: an
      // icon a caller could name is one app wearing another's face.
    }, source.kind === 'app' ? source.id ?? null : null)
      .catch(err => { logger.warn('notify: push is best-effort', { error: String(err) }); });
  } catch (err) {
    /* notifications are best-effort — swallow so the triggering action still succeeds */
    logger.warn('notify: continuing after a suppressed failure', { error: String(err) });
  }
  return result;
}
