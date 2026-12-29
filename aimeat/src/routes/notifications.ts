/**
 * @file notifications.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description In-app notification inbox API. A notification is a small memory record under the
 *   recipient's owner GHII (created server-side by events via services/notify.ts). These routes let
 *   the recipient list their notifications + unread count (for the header bell), mark them read,
 *   and let apps/agents post a notification to their OWN owner (bell + web push, deep-linked).
 *   Owner-scoped: a caller only ever sees their own owner's notifications.
 * @structure
 *   - GET    /v1/notifications          — list (newest first, ?limit= up to 200, ?unread=1) + unread and total; each row carries source and group
 *   - GET    /v1/notifications/settings — what the owner decided (notification-settings.ts)
 *   - PUT    /v1/notifications/settings — the whole record, owner only
 *   - GET    /v1/notifications/senders  — who may notify this owner, with counts and the owner's decision per sender
 *   - POST   /v1/notifications          — create a notification for the caller's own owner (notification-create.ts)
 *   - POST   /v1/notifications/read     — mark notifications read ({ ids } or { all: true })
 *   - DELETE /v1/notifications          — clear notifications (all, or a given { ids }) — the bell's "Clear all"
 * @usage app.use(notificationsRouter(config, storage));
 * @version-history
 *   2026-12-29 — `messages_withheld` counts messages only: the notice of a followed document, which GET gives
 *     an agent or an app without its title, has no permission to ask for.
 *   2026-12-26 — GET gives an AI reader the risk marks of every notice that repeats another account's words,
 *     as it gave them for a message: an invitation to a matter, a signing request, a note with a request
 *     (security review portion 80).
 *   2026-12-22 — Security review portion 32. GET leaves the message out of a notice that quotes one for a
 *     caller without the mailbox permission (`withheld` on the row, `messages_withheld`) and gives an
 *     AI reader risk marks (F-70a23f8c4b, F-8f09dd36c9); `group` comes from the sender
 *     (F-0038786625). /:id/answered names the app or the agent that acted and leaves an undecided
 *     question open for them (409 QUESTION_OPEN; F-d78fced770). /read writes on the version read and
 *     takes at most MAX_READ_IDS ids (F-9fea6bf92b, F-eaf784438b). POST answers 429 with Retry-After
 *     past the sender's limit (F-fff3296da0).
 *   2026-12-02 — GET /v1/notifications with no query is a part of GET /v1/shell (routes/shell/shell.ts); same answer.
 *   2026-11-08 — GET /senders lists the owner's outside apps (kind `ecosystem`) that hold
 *     notifications:send or mail an automation report, each with the owner's decision, so the owner
 *     can mute one (secaudit2026nov08 round 14, notification-create:ecosystem-sender-labelled-as-owner).
 *   2026-11-04 — No per-key loop for a storage without bulkBinMemory or bulkDeleteMemory: both are
 *     required on Storage (codebase analysis 2026-11-03, item D-e).
 *   2026-11-04 — GET reads the page it answers with and the unread and total counts in SQL
 *     (readNotificationInbox); /:id/answered and POST /read with ids read the named rows by the key's
 *     end, and POST /read with all reads the unread rows. Same answers (codebase analysis 2026-11-03, item C7).
 *   2026-10-25 — POST /v1/notifications/:id/answered: a notice whose button ran shows the answer and
 *     loses its buttons, for every kind (services/notification-answers.ts; secaudit2026oct22).
 *   2026-10-16 — DELETE /v1/notifications from an agent or an app grant puts the notifications in the
 *     deleted-memory bin (bulkBinMemory) and answers in_bin and restorable_until; the account holder
 *     in person still clears for good. memory:delete, a default agent scope, removed them for good
 *     (invariant 8 as ruled by the developer on 2026-10-16).
 *   2026-10-16 — The senders read lists the owner's own agents (getAgentsByOwner), not every agent (QA audit P7-10).
 *   2026-10-16 — GET and POST /read read the caller's own notifications, every row, through
 *     listOwnerNotificationRecords. POST /read listed the node's oldest 500 rows of all owners and
 *     answered marked: 0 for every newer row; GET took the owner's first 1000 rows oldest first (QA audit F13-01).
 *   v1.7.0 -- 2026-09-25 -- GET serves a row's buttons only when the page may run them: an `api`
 *     button whose endpoint is not a door of this node's API, or a button of a kind the page does not
 *     know, is dropped from the answer and logged (services/notify.ts servableNotifActions).
 *   v1.6.0 -- 2026-09-13 -- The settings and senders doors answer 503 SETTINGS_UNAVAILABLE when the
 *     record cannot be read, instead of defaults the page would have saved over the owner's real
 *     settings; PUT writes through updateNotificationSettings, which keeps the digest bookmark from
 *     the record as it is when writing (docs/pitfalls.md §84).
 *   v1.4.0 -- 2026-08-30 -- The Notifications page in the poster face: rows carry their source and
 *     group (derived for older rows), the list takes ?limit and ?unread, the owner's settings have
 *     their own GET/PUT, and /senders says who may notify the owner. POST is the shared service call.
 *   Notification body limit 1 000 → 10 000 — 2026-07-30 — matched in openapi.yaml.
 *   v1.3.0 -- 2026-07-19 -- DELETE /v1/notifications: "Clear all" from the header bell removes the owner's
 *     notif rows (owner-scoped list → bulkDeleteMemory, per-key fallback); optional { ids } to clear a subset.
 *   v1.5.0 -- 2026-09-07 -- POST answers 502 NOTIFICATION_NOT_STORED instead of 201 when the
 *     notification was not written. 201 means created, and this door answered it with
 *     `created: false` in the body. A MUTED notification keeps its 201: nothing failed.
 *   v1.0.0 -- 2026-06-08 -- Initial: memory-backed notification inbox.
 *   v1.1.0 -- 2026-07-02 -- POST /v1/notifications: apps/agents notify their own owner
 *     (scope notifications:send); app notifications deep-link back to the app by default.
 *   v1.2.0 -- 2026-07-18 -- Notifications carry inline actions[] (server-set only); the public
 *     create route rejects a client-supplied actions field to keep reply/api actions trusted.
 */
import { Router, type Response } from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { success, error } from '../middleware/envelope.js';
import { requireAuth, requireScope, requireRole } from '../auth/middleware.js';
import { NOTIF_PREFIX, servableNotifActions, type NotifAction } from '../services/notify.js';
import { emitChange } from '../services/event-bus.js';
import { createPrincipalNotification, NotificationCreateError } from '../services/notifications/create.js';
import {
  readNotificationSettingsStrict, updateNotificationSettings, normalizeSettings, sourceOf, groupOfType, groupOfNotice, senderKey, prefsFor, readMailLog,
  NOTIF_GROUPS, type NotifSource, type NotificationSettings,
} from '../services/notifications/settings.js';
import { listOwnerNotifications, readNotificationInbox, findOwnerNotificationsByIds } from '../services/notifications/sweeps.js';
import { logger } from '../utils/logger.js';
import { answerNotifications, outcomeOfAction, type NotifAnswer } from '../services/notifications/answers.js';
import { callerPrincipal, isOwnerInPerson, resolveIdentity } from '../utils/gaii.js';
import { updateMemoryRecord, UNCHANGED } from '../services/record-cas.js';
import { quotesMessage, withheldFrom, withoutQuote, wordsOfOthers } from '../services/notifications/withheld.js';
import { MESSAGES_READ_AS_OWNER_SCOPE } from '../services/owner-scope/mailbox-reader.js';
import { riskForRead, withRisk } from '../services/content/risk-read.js';
import { serviceAsk } from '../services/permission-ask.js';
import { credentialKind } from '../services/caller-facts.js';
import { scopeIsCovered } from '../utils/scope-coverage.js';
import { registerShellPart } from './shell/shell.js';

interface NotifValue { id: string; type: string; title: string; body: string; link: string; actions?: NotifAction[]; read: boolean; createdAt: string; source?: NotifSource; i18n?: unknown; held?: boolean; answered?: NotifAnswer; ref?: string; others_words?: boolean }

/** The most ids one mark-as-read names: five of the largest pages the list answers. */
const MAX_READ_IDS = 1000;

/** The data of GET /v1/notifications: the newest page of the owner's inbox and the unread and total counts. */
async function notificationInboxData(
  { storage, config }: { storage: Storage; config: AimeatConfig }, auth: NonNullable<Express.Request['auth']>, opts: { limit: number; unreadOnly: boolean },
): Promise<{ notifications: unknown[]; unread: number; total: number; messages_withheld?: unknown; content_risk_warning?: string }> {
  const owner = auth.owner;
  const ghii = `${owner}@${config.nodeId}`;
  const reader = { kind: 'caller', auth };
  // The page, newest first, and the two counts, read in SQL: the rows a sort and a slice of every
  // notification of 90 days gave, without loading the rest (codebase analysis 2026-11-03, item C7).
  const inbox = await readNotificationInbox(storage, ghii, opts);
  let withheld = 0;
  const shown = inbox.rows
    // The message a notice quotes is the mailbox's: without its permission the notice stays and the
    // message is left out, as on every memory read (services/notifications/withheld.ts).
    .map((r) => {
      if (!withheldFrom(reader, r)) return r.value as NotifValue;
      // Only a message has a permission to ask for; a followed document's notice says where it is read.
      if (quotesMessage(r.value)) withheld++;
      return withoutQuote(r.value, reader) as unknown as NotifValue;
    })
    // Who sent it and which group it belongs to travel with every row, derived for the rows
    // written before the source did, so the page and the bell never have to guess. The buttons
    // travel only when the page may run them: the owner's browser runs an `api` button with the
    // owner's own session, so one that does not call a door of this node is dropped and logged,
    // whatever wrote the record and whenever (services/notify.ts servableNotifActions).
    .map(v => ({ ...v, actions: servableNotifActions(v.actions, { recipient: ghii, notif: v.id }), source: sourceOf(v), group: groupOfNotice(v.type, sourceOf(v)) }))
    // An answered notice says whether the reader gave the answer, so the page can say "You allowed this".
    .map(v => (v.answered ? { ...v, answered: { ...v.answered, by_you: v.answered.by === ghii || v.answered.by === owner } } : v));
  // An AI reader gets the words another person wrote with their risk marks, as the mailbox reads give them.
  const quoting = isOwnerInPerson(auth) ? [] : shown.filter(v => wordsOfOthers(v) && !('withheld' in v));
  const risk = await riskForRead({ storage, config }, { inPerson: isOwnerInPerson(auth), ownerGhii: ghii, principal: auth.sub },
    quoting.map(v => ({ subject: { kind: 'external' as const, owner: ghii, ref: `notification:${v.id}` }, text: [v.title, v.body].filter(s => s?.trim()).join('\n\n') })));
  const riskOf = new Map(quoting.map((v, i) => [v.id, risk.items[i] ?? null]));
  const list = shown.map(({ others_words: _marksOnly, ...v }) => withRisk(v as unknown as Record<string, unknown>, riskOf.get(v.id) ?? null, ['title', 'body', 'i18n']));
  const ask = withheld && credentialKind(auth) === 'agent' ? serviceAsk(auth.sub, [MESSAGES_READ_AS_OWNER_SCOPE], config.baseUrl) : null;
  return {
    notifications: list, unread: inbox.unread, total: inbox.total,
    ...(withheld ? { messages_withheld: { count: withheld, ...(ask ?? {}) } } : {}),
    ...(risk.warning ? { content_risk_warning: risk.warning } : {}),
  };
}

export function notificationsRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();
  const ownerGhii = (req: Express.Request) => `${req.auth!.owner}@${config.nodeId}`;

  /* ── GET /v1/notifications — the caller's inbox (newest first) + unread count ──
   * SCOPE BY OWNER, not globally. The old query — `listAllMemory({prefix, limit:500})` —
   * fetched 500 rows across ALL owners. On the Kysely (prod) backend that orders by key
   * ASC (notification keys are `notif.<ISO>.<id>`, so ASC = oldest-first), so once the
   * node held >500 notifications total, the window was entirely OLD rows and every recent
   * notification for every owner fell outside it — the bell silently froze. The read is now
   * on THIS owner's identity with no window at all (bounded by the 90-day TTL); a window of
   * 1000 in key order still cut an owner's newest rows past 1000 (QA audit F13-01). The newest
   * page and the unread and total counts come from SQL over this owner's rows (readNotificationInbox). */
  const inbox = async (req: Express.Request, query: Record<string, unknown>) => {
    const onlyUnread = query.unread === '1' || query.unread === 'true';
    const limit = Math.min(200, Math.max(1, Number(query.limit) || 50));
    return success(config.nodeId, await notificationInboxData({ storage, config }, req.auth!, { limit, unreadOnly: onlyUnread }));
  };
  router.get('/v1/notifications', requireAuth(), requireScope('memory:read'), async (req, res) => {
    res.json(await inbox(req, req.query));
  });
  // The header's bell asks the path with no query; GET /v1/shell takes the account holder in person,
  // whom requireScope passes.
  registerShellPart(storage, '/v1/notifications', async (req) => ({ status: 200, body: await inbox(req, {}) }));

  /**
   * The settings could not be read, so neither shown nor saved. Defaults in their place would look
   * exactly like the owner's record to the page, which saves the whole record: one toggle would have
   * erased every muted sender and the quiet hours.
   */
  const unavailable = (res: Response, err: unknown) => {
    logger.warn('notification settings: storage read failed, refusing rather than serving defaults', { error: String(err) });
    res.status(503).json(error(config.nodeId, 'SETTINGS_UNAVAILABLE', 'Your notification settings could not be read just now, so nothing was shown or saved. Try again in a moment.'));
  };

  /* ── GET /v1/notifications/settings — what the owner decided (defaults when nothing was written) ── */
  router.get('/v1/notifications/settings', requireAuth(), requireRole('owner'), async (req, res) => {
    try {
      res.json(success(config.nodeId, { settings: await readNotificationSettingsStrict(storage, ownerGhii(req)), groups: NOTIF_GROUPS }));
    } catch (err) { unavailable(res, err); }
  });

  /* ── PUT /v1/notifications/settings — the whole record; unknown fields dropped, bad values defaulted.
   * Owner only: the key is under a reserved prefix (utils/reserved-keys.ts), so a granted app cannot write it
   * through the memory door either, which is what keeps "mute" the owner's decision alone. ── */
  router.put('/v1/notifications/settings', requireAuth(), requireRole('owner'), async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const incoming = normalizeSettings(body.settings ?? body);
    try {
      // The digest bookkeeping is the node's, not the client's: keep what the sweep wrote, read from
      // the record as it is at the moment of writing and never from a read that fell back to defaults.
      const saved = await updateNotificationSettings(storage, ownerGhii(req), current => ({ ...incoming, lastDigestAt: current.lastDigestAt }));
      emitChange('notifications', ownerGhii(req));
      res.json(success(config.nodeId, { settings: saved }));
    } catch (err) { unavailable(res, err); }
  });

  /* ── GET /v1/notifications/mail — the last emails the node sent to the owner's own address: what
   * kind and when, never the content. Written by the sites that address the owner (a code, a login
   * link, a reset, the workflow email, the digest, the nudge). ── */
  router.get('/v1/notifications/mail', requireAuth(), requireRole('owner'), async (req, res) => {
    const entries = await readMailLog(storage, ownerGhii(req));
    res.json(success(config.nodeId, { entries, total: entries.length }));
  });

  /* ── GET /v1/notifications/senders — who may notify this owner, with what each did in 30 days:
   * the node's own groups, the apps whose grant carries notifications:send, the owner's agents
   * with the scope, and the extensions that have notified. Each with the owner's decision. ── */
  router.get('/v1/notifications/senders', requireAuth(), requireRole('owner'), async (req, res) => {
    const ghii = ownerGhii(req);
    const owner = req.auth!.owner as string;
    // The page edits from what this door returns, so it gets the record or a refusal, never defaults.
    let settings: NotificationSettings;
    try { settings = await readNotificationSettingsStrict(storage, ghii); } catch (err) { unavailable(res, err); return; }
    const since = Date.now() - 30 * 864e5;
    const rows = (await listOwnerNotifications(storage, ghii)).map(n => n.value);
    const stat = new Map<string, { count: number; last_at: string | null }>();
    const groupStat = new Map<string, { count: number; last_at: string | null }>();
    for (const n of rows) {
      const src = sourceOf(n);
      const recent = new Date(n.createdAt).getTime() >= since;
      const bump = (m: Map<string, { count: number; last_at: string | null }>, k: string) => {
        const s = m.get(k) ?? { count: 0, last_at: null };
        if (recent) s.count++;
        if (!s.last_at || n.createdAt > s.last_at) s.last_at = n.createdAt;
        m.set(k, s);
      };
      if (src.kind === 'aimeat' || src.kind === 'owner') bump(groupStat, groupOfType(n.type)); else bump(stat, senderKey(src));
    }
    const groups = NOTIF_GROUPS.map(g => ({ group: g, ...(groupStat.get(g) ?? { count: 0, last_at: null }), prefs: prefsFor(settings, { kind: 'aimeat', name: 'AIMEAT' }, g === 'organisms' ? 'workspace' : g === 'messages' ? 'direct_message' : g === 'workflows' ? 'workflow' : g === 'apps' ? 'app_member' : g === 'account' ? 'budget' : 'other') }));
    const senders: Array<Record<string, unknown>> = [];
    const add = (src: NotifSource, extra: Record<string, unknown>) => {
      const key = senderKey(src);
      senders.push({ kind: src.kind, id: src.id ?? src.name, name: src.name, key, ...(stat.get(key) ?? { count: 0, last_at: null }), prefs: prefsFor(settings, src, ''), ...extra });
    };
    for (const g of await storage.listAppGrantsByOwner(owner)) {
      if (g.revoked || !(g.scopes ?? []).includes('notifications:send')) continue;
      add({ kind: 'app', name: g.appName, id: g.app }, { grant_id: g.grantId, granted_at: g.createdAt });
    }
    // The owner's own agents, not every agent on the node (QA audit P7-10).
    for (const a of await storage.getAgentsByOwner(owner)) {
      if (!(a.defaultScopes ?? []).includes('notifications:send')) continue;
      add({ kind: 'agent', name: a.displayName || a.name, id: a.gaii }, { last_seen: a.lastSeen ?? null });
    }
    // The owner's outside apps that may notify them or mail them an automation report, each its own
    // sender the owner can mute (secaudit2026nov08 round 14).
    const mailingApps = new Set((await storage.listAutomationRecipesByOwner(owner)).filter(r => r.email === true).map(r => r.app));
    for (const e of await storage.getEcosystemAppsByOwner(owner)) {
      if (e.status === 'revoked' || !(scopeIsCovered(e.scopes ?? [], 'notifications:send') || mailingApps.has(e.app))) continue;
      add({ kind: 'ecosystem', name: e.displayName || e.app, id: e.geai }, { granted_at: e.createdAt });
    }
    const seen = new Set(senders.map(s => s.key as string));
    for (const n of rows) {
      const src = sourceOf(n);
      if (src.kind !== 'extension' && src.kind !== 'app' && src.kind !== 'agent' && src.kind !== 'ecosystem') continue;
      const key = senderKey(src);
      if (seen.has(key)) continue;
      seen.add(key);
      add(src, { granted_at: null });
    }
    res.json(success(config.nodeId, { groups, senders, settings }));
  });

  /* ── POST /v1/notifications — notify the CALLER's OWN owner (bell + web push) ──
   * Self-targeted only: the recipient is always req.auth.owner — no surface for pushing at
   * arbitrary owners. Owner sessions pass requireScope's owner bypass; agents need the
   * 'notifications:send' scope granted at device-auth; apps need it in their app grant.
   * App notifications get the app's name prefixed (provenance — an app cannot impersonate the
   * node) and default their deep link to the app itself, so clicking the push reopens the app. */
  router.post('/v1/notifications', requireAuth(), requireScope('notifications:send'), async (req, res) => {
    try {
      const auth = req.auth!;
      const r = await createPrincipalNotification(storage, config, { owner: auth.owner as string, sub: auth.sub, roles: auth.roles, app_grant: auth.app_grant ?? null }, (req.body ?? {}) as Record<string, unknown>);
      // 201 MEANS IT WAS CREATED. `createPrincipalNotification` is best-effort BY DESIGN — it
      // swallows a storage failure so that the action which triggered the notification still
      // succeeds, which is right for its four internal callers, where notifying is a side effect of
      // work that already happened. It is wrong here: this door exists to send a notification and
      // nothing else, and it answered 201 with `stored: false` in the body, so the caller was told
      // the owner had been told. Measured 2026-09-07 against a storage that refuses every write.
      //
      // `muted` is NOT this case and keeps its 201: the owner said "nothing from you", the node
      // honoured it, and the answer carries `muted: true` for the caller to read. Nothing failed.
      if (!r.created && !r.muted) {
        res.status(502).json(error(config.nodeId, 'NOTIFICATION_NOT_STORED',
          'The notification could not be stored, so nobody was told. Nothing about your own work failed — try again, and if it keeps failing, say so in a message instead.',
          undefined, r));
        return;
      }
      res.status(201).json(success(config.nodeId, r, [
        { description: 'List your notifications', method: 'GET', url: '/v1/notifications' },
      ]));
    } catch (err) {
      if (err instanceof NotificationCreateError && err.retryAfterSec) res.set('Retry-After', String(err.retryAfterSec));
      if (err instanceof NotificationCreateError) { res.status(err.status).json(error(config.nodeId, err.code, err.message)); return; }
      res.status(500).json(error(config.nodeId, 'INTERNAL_ERROR', String(err)));
    }
  });

  /* ── POST /v1/notifications/read — mark notifications read ({ ids: [...] } or { all: true }) ── */
  /* ── POST /v1/notifications/:id/answered — the button this page ran has answered ──
   * { action: '<button id>', already?: true }. The bell and the Notifications page call it after an
   * `api` button's own call answered (ok, or "already decided" with `already`), so the notice shows
   * the answer, who gave it and when, and never offers its buttons again, for every kind of
   * notification (services/notifications/answers.ts; the developer, 2026-10-25). Only a button the
   * notice really carries may be named, and only on the caller's own account. */
  router.post('/v1/notifications/:id/answered', requireAuth(), requireScope('memory:write'), async (req, res) => {
    const ghii = ownerGhii(req);
    const id = req.params.id as string;
    const action = typeof req.body?.action === 'string' ? req.body.action : '';
    const row = (await findOwnerNotificationsByIds(storage, ghii, [id])).map(r => r.value as NotifValue).find(v => v.id === id);
    if (!row) { res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No such notification on this account.')); return; }
    if (row.answered) { res.json(success(config.nodeId, { answered: row.answered })); return; }
    if (!(row.actions ?? []).some(a => a.id === action && a.kind === 'api')) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'Name a button this notification carries: { "action": "<id>" }.'));
      return;
    }
    // The page is the owner's own, and its button's call has run. An agent or an app names itself and
    // says only that the notice is answered, never which way, and a question with a `ref` is closed by
    // the flow that decides it, so nobody else can take its buttons away.
    const inPerson = isOwnerInPerson(req.auth);
    if (!inPerson && row.ref) {
      res.status(409).json(error(config.nodeId, 'QUESTION_OPEN',
        'Nobody has answered this question yet, so it keeps its buttons. Answer it first, and the notification closes by itself.'));
      return;
    }
    const grant = req.auth!.app_grant ? await storage.getAppGrant(req.auth!.app_grant) : null;
    const answer = {
      outcome: req.body?.already === true || !inPerson ? 'answered' as const : outcomeOfAction(action),
      by: callerPrincipal(req.auth!, config.nodeId, grant?.app), at: new Date().toISOString(),
    };
    await answerNotifications(storage, ghii, { id }, answer);
    // What is stored, which is another answer when one was written first.
    const stored = (await findOwnerNotificationsByIds(storage, ghii, [id])).at(0)?.value as NotifValue | undefined;
    if (!stored) { res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No such notification on this account.')); return; }
    res.json(success(config.nodeId, { answered: stored.answered ?? null }));
  });

  router.post('/v1/notifications/read', requireAuth(), requireScope('memory:write'), async (req, res) => {
    const ghii = ownerGhii(req);
    const { ids, all } = req.body ?? {};
    if (!all && !Array.isArray(ids)) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'Provide ids[] or all:true'));
      return;
    }
    // The contract's maxItems too; here it holds when security.request_body_check only observes.
    if (!all && ids.length > MAX_READ_IDS) {
      res.status(400).json(error(config.nodeId, 'VALIDATION_ERROR', `Provide at most ${MAX_READ_IDS} ids in one call, or all:true. Nothing was marked.`));
      return;
    }
    const idSet = Array.isArray(ids) ? new Set(ids) : null;
    // The caller's own rows (QA audit F13-01): this read was the node's oldest 500 notification rows
    // of every owner, so past 500 it found none of the caller's newer ones. `all` reads the unread
    // rows, the ids read their own rows by the key's end; the loop below skips a read row either way
    // (codebase analysis 2026-11-03, item C7).
    const items = all
      ? await storage.listInboxRows(ghii, NOTIF_PREFIX, { unreadOnly: true })
      : await findOwnerNotificationsByIds(storage, ghii, idSet ?? []);
    let marked = 0;
    for (const r of items) {
      const v = r.value as NotifValue;
      if (!v || v.read) continue;
      if (!all && !idSet?.has(v.id)) continue;
      // On the version read, so an answer given meanwhile keeps its words and a cleared notice stays gone.
      const written = await updateMemoryRecord(storage, ghii, r.key, rec => {
        const cur = rec?.value as NotifValue | undefined;
        return !cur || cur.read ? UNCHANGED : { value: { ...cur, read: true } };
      });
      if (written) marked++;
    }
    res.json(success(config.nodeId, { marked }));
  });

  /* ── DELETE /v1/notifications — clear the caller's notifications (all, or a given { ids: [...] }) ──
   * "Clear all" from the header bell: notifications are per-owner memory rows under NOTIF_PREFIX, so we
   * list THIS owner's notif rows (owner-scoped, never NOT deleteMemoryByPrefix which spans all owners)
   * and remove them.
   *
   * WHO CLEARS DECIDES WHERE THEY GO. The account holder in person clears their own bell for good
   * (bulkDeleteMemory), as before: nothing of theirs is lost that they did not choose to lose, and a
   * bin full of read notifications is noise. Any other principal (an agent, an app grant) holds
   * memory:delete, which is in every agent's default scopes because what it removes goes to the
   * deleted-memory bin, so its clear goes there too (bulkBinMemory) and the owner can put a
   * notification back with POST /v1/memory/:key/restore for the grace period. Until 2026-10-16 an
   * agent cleared the owner's notifications for good on the default scope (invariant 8 as ruled by
   * the developer on 2026-10-16). */
  router.delete('/v1/notifications', requireAuth(), requireScope('memory:delete'), async (req, res) => {
    const ghii = ownerGhii(req);
    const ids = Array.isArray(req.body?.ids) ? new Set(req.body.ids) : null;
    const mine = await storage.listMemory(ghii, { prefix: NOTIF_PREFIX });
    const refs = mine
      .filter(r => { const v = r.value as NotifValue; return v && v.id && (!ids || ids.has(v.id)); })
      .map(r => ({ ownerGaii: ghii, key: r.key }));
    const toBin = !isOwnerInPerson(req.auth);
    let cleared = 0;
    if (refs.length) {
      if (toBin) {
        const by = resolveIdentity(req.auth!, config.nodeId);
        cleared = await storage.bulkBinMemory(refs, by);
      } else {
        cleared = await storage.bulkDeleteMemory(refs);
      }
      emitChange('notifications', ghii);
    }
    const graceDays = config.memoryDeleteGraceDays;
    res.json(success(config.nodeId, toBin
      ? { cleared, in_bin: true, restorable_until: graceDays > 0 ? new Date(Date.now() + graceDays * 86_400_000).toISOString() : null }
      : { cleared }));
  });

  return router;
}
