/**
 * @file push.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Web push notification service -- manages VAPID-based push subscriptions
 *   and sends notifications to individual users or broadcasts to organism members.
 * @structure
 *   - PushPayload interface (notification content shape)
 *   - PushService interface (subscribe, unsubscribe, send, broadcast)
 *   - createPushService() factory (configures web-push with VAPID keys)
 * @usage
 *   import { createPushService } from '../services/push.js';
 *   const push = createPushService(config, storage);
 *   await push.sendNotification(ownerName, { title: '...', body: '...' });
 * @version-history
 *   v1.5.0 -- 2026-12-24 -- subscribe takes the person's sign-in, so its sign-out ends the device
 *     (security review, item 32.1).
 *   v1.4.0 -- 2026-12-22 -- Security review portion 32. One send goes through push-send.ts (address check
 *     at connect, deadline, bounded reply) and a device that fails pushMaxFailures times in a row is
 *     removed (F-bdb03560f2, F-c2ad8746e3); which devices receive and how many are kept is
 *     push-devices.ts (F-63b2dd0aa4, F-37dd88f612, F-4b7742f766); an extension whose name is only a word
 *     of the title is still named before it (F-f57357842a). The text of a locale key is read in
 *     notifications/notice-text.ts.
 *   v1.3.0 -- 2026-11-10 -- A push is written in the recipient's language and names its sender.
 *     `i18n` carries `notiftext.` keys that sendNotification resolves with the owner's locale
 *     (the bell already did this, the push carried the English fallback), and `from` puts the
 *     sender's name before a title that does not already say it. Both are taken off before the
 *     payload is sent. Chrome on Android hides a push behind a spam warning when its on-device
 *     model reads the title, body and button text as deceptive; a member reported several AIMEAT
 *     pushes landing there.
 *   v1.2.1 -- 2026-09-26 -- broadcastToOrganism takes each member's account name from localAccountName (utils/gaii.ts), which keeps an identity of another node whole, so it never names the local namesake (secaudit 2026-09, F-1).
 *   v1.2.0 -- 2026-08-11 -- One subscription per DEVICE (audit H-8): sendNotification fans out over
 *     every device the owner registered and prunes only the endpoint that reported itself gone;
 *     unsubscribe takes an optional endpoint.
 *   v1.0.0 -- 2026-04-15 -- Initial push notification service
 *   v1.1.0 -- 2026-05-21 -- Add stats counter instrumentation (push_sent, push_failed, push_expired_subs)
 */

import { createRequire } from 'node:module';
import type { AimeatConfig } from '../config.js';
import type { Storage, PushSubscriptionRecord } from '../storage/interface.js';
import { logger } from '../utils/logger.js';
import { localAccountName } from '../utils/gaii.js';
import { toLocale, type Locale } from '../i18n.js';
import { noticeTextIn } from './notifications/notice-text.js';
import { getStats } from './stats.js';
import { displayPrefsFor } from './display-prefs.js';
import { receivingDevices, registerDevice, type DeviceRegistrant } from './notifications/push-devices.js';
import { sendWebPush, settlePushFailure } from './notifications/push-send.js';

const require = createRequire(import.meta.url);

/** How many of a person's devices one notice is sent to at the same time. */
const DEVICES_AT_ONCE = 5;

/** Words in the reader's language: a locale key under `notiftext.` (full path) and its {var} values. */
export interface PushText { key: string; vars?: Record<string, string | number> }

export interface PushPayload {
  /** The English fallback, sent as is when `i18n.title` is absent or no language has its key. */
  title: string;
  body: string;
  icon?: string;
  badge?: string;
  url?: string;
  tag?: string;
  /** OS-level notification action buttons ({ action, title }); the SW renders + routes these. */
  actions?: Array<{ action: string; title: string; i18n?: PushText }>;
  data?: Record<string, unknown>;
  /** The title and body in the recipient's language, resolved in sendNotification. */
  i18n?: { title?: PushText; body?: PushText };
  /**
   * The sender's name when someone other than the node sent it (an app, an agent, an extension, an
   * outside app). It goes before the title unless the title already names the sender, so the lock
   * screen never shows words with no one behind them.
   */
  from?: string;
}

/** The language a person reads their notifications in: the one on their account, else English. */
export async function pushLocaleOf(storage: Storage, ownerName: string): Promise<Locale> {
  return toLocale((await displayPrefsFor(storage, ownerName)).locale ?? undefined);
}

/**
 * The sender's name before the title, unless the title already names it as its sender: `<name>: …`, as
 * the node writes it for an app and an agent, or the name alone. The name anywhere else in the words
 * does not say who sent them, because the sender writes the title and may choose its name to fit.
 */
export function titleWithSender(title: string, from: string | undefined): string {
  const name = from?.trim();
  if (!name) return title;
  const said = title.trim().toLowerCase();
  const named = said === name.toLowerCase() || said.startsWith(`${name.toLowerCase()}:`);
  return named ? title : `${name}: ${title}`;
}

/** What goes on the wire: the words resolved for this owner, and the fields only the node reads taken off. */
async function wirePayload(storage: Storage, ownerName: string, payload: PushPayload): Promise<Omit<PushPayload, 'i18n' | 'from'>> {
  const { i18n, from, actions, ...rest } = payload;
  const wantsWords = !!(i18n?.title || i18n?.body || actions?.some(a => a.i18n));
  const locale = wantsWords ? await pushLocaleOf(storage, ownerName) : 'en';
  const said = (t: PushText | undefined): string | null => (t ? noticeTextIn(locale, t) : null);
  return {
    ...rest,
    title: titleWithSender(said(i18n?.title) ?? payload.title, from),
    body: said(i18n?.body) ?? payload.body,
    ...(actions ? { actions: actions.map(a => ({ action: a.action, title: said(a.i18n) ?? a.title })) } : {}),
  };
}

export interface PushService {
  readonly enabled: boolean;
  /**
   * Register one device. A second device joins the first rather than replacing it (audit H-8).
   *
   * `appId` names the app whose OWN ORIGIN this subscription came from, and is omitted for the
   * node's own pages. It is the caller's to resolve from the session, never from a request body.
   * `registeredBy` names the agent or outside app that registers the device for its owner, from the
   * session too, and is omitted for the person's own session and for a hosted app.
   * `sessionId` is the person's own sign-in, whose sign-out ends the device.
   */
  subscribe(
    ownerName: string,
    subscription: { endpoint: string; keys: { p256dh: string; auth: string } },
    appId?: string | null,
    registrant?: DeviceRegistrant | null,
    sessionId?: string | null,
  ): Promise<PushSubscriptionRecord>;
  /** With `endpoint`, drop that one device; without it, every device this owner has. */
  unsubscribe(ownerName: string, endpoint?: string): Promise<boolean>;
  /**
   * Deliver to every device the owner has registered. True when at least one accepted it.
   *
   * `fromApp` names the app the notification is FROM. When that app has devices of its own, they are
   * the only ones that receive: a person who installed the app and allowed notifications there wants
   * it to arrive as that app, and sending to both would notify them twice for one event. When it has
   * none, the node's own devices receive instead, so an app's notification is never lost for want of
   * being installed.
   */
  sendNotification(ownerName: string, payload: PushPayload, fromApp?: string | null): Promise<boolean>;
  broadcastToOrganism(organismId: string, payload: PushPayload): Promise<number>;
}

export function createPushService(config: AimeatConfig, storage: Storage): PushService {
  const enabled = config.pushEnabled && !!config.vapidPublicKey && !!config.vapidPrivateKey;

  let webpush: typeof import('web-push') | null = null;
  if (enabled) {
    try {
      webpush = require('web-push') as typeof import('web-push');
      webpush.setVapidDetails(
        config.vapidSubject,
        config.vapidPublicKey!,
        config.vapidPrivateKey!,
      );
      logger.info('Push notification service initialized');
    } catch (err) {
      logger.warn('Failed to initialize web-push', { error: String(err) });
    }
  }

  return {
    get enabled() { return enabled && webpush !== null; },

    async subscribe(ownerName, subscription, appId, registrant, sessionId) {
      const record: PushSubscriptionRecord = {
        ownerName,
        endpoint: subscription.endpoint,
        keys: subscription.keys,
        createdAt: new Date().toISOString(),
        // Registering is not receiving. A device that has just subscribed has accepted nothing yet,
        // and saying so is the whole point of the column (migration 0074).
        lastUsedAt: null,
        appId: appId ?? null,
        registeredBy: registrant?.registeredBy ?? null,
        registeredCredentialIssuedAt: registrant?.registeredCredentialIssuedAt ?? null,
        sessionId: sessionId ?? null,
      };
      return registerDevice(storage, record);
    },

    async unsubscribe(ownerName, endpoint) {
      return storage.deletePushSubscription(ownerName, endpoint);
    },

    async sendNotification(ownerName, payload, fromApp) {
      if (!webpush) return false;
      // FAN OUT. A person has more than one browser, and each is its own row since 2026-08-11.
      // Delivery is per device: one endpoint failing says nothing about the others, so a dead one is
      // pruned on its own and the rest still receive. A few at a time: the push services rate-limit a
      // burst from one sender, and one that does not answer holds only its own group until the deadline.
      const all = await receivingDevices(storage, ownerName);
      // THE APP'S OWN DEVICES WIN, AND THEY WIN ALONE. An installed app is its own origin, so a
      // notification arriving there wears the app's name and icon rather than this node's, which on
      // iOS is the only way it ever does. Sending to the node's devices as well would notify the
      // person twice for one event. An app with no devices of its own falls back to them, so
      // choosing not to install anything loses nothing.
      const own = fromApp ? all.filter(s => s.appId === fromApp) : [];
      const subs = own.length > 0 ? own : all.filter(s => !s.appId);
      if (!subs.length) return false;
      const wire = JSON.stringify(await wirePayload(storage, ownerName, payload));
      const sender = webpush;
      let delivered = 0;
      const deliver = async (sub: PushSubscriptionRecord): Promise<void> => {
        try {
          await sendWebPush(sender, sub, wire, 86400);
          // COUNT THE DELIVERY BEFORE WRITING IT DOWN. The notification has arrived; stamping when
          // this device last accepted one is bookkeeping. With the write above this line, a storage
          // hiccup threw into the catch below and a delivered notification was counted as failed and
          // logged as one, which is the same lie in the other direction from the one being fixed
          // here. Best-effort, and it says so when it does not happen.
          getStats()?.incrementTyped('push_sent', 'general');
          delivered++;
          await storage.markPushSubscriptionDelivered(ownerName, sub.endpoint, new Date().toISOString())
            .catch(err => logger.warn('Push delivered, but its timestamp was not written', {
              ownerName, endpoint: sub.endpoint, error: String(err),
            }));
        } catch (err: unknown) {
          const { statusCode, unreached } = err as { statusCode?: number; unreached?: boolean };
          // Remove THAT endpoint; deleting by owner here would take the person's working devices down
          // with the dead one. A send that found no network or no address is this node's trouble as
          // often as the device's, so it does not count.
          const after = await settlePushFailure(err, config.pushMaxFailures, {
            remove: () => storage.deletePushSubscription(ownerName, sub.endpoint),
            count: async () => (unreached ? { failures: 0, since: null } : storage.markPushSubscriptionFailed(ownerName, sub.endpoint, new Date().toISOString())),
          });
          if (after.outcome === 'gone') {
            logger.info('Push subscription expired, removed', { ownerName, endpoint: sub.endpoint });
            getStats()?.increment('push_expired_subs');
          } else {
            // THE ANSWER IS ALREADY IN HAND, so it goes on the line. `String(err)` renders a
            // WebPushError as "Received unexpected response code" and drops both the status and the
            // service's own words, so a 403 with {"reason":"BadJwtToken"} reached nobody. A peer
            // operator spent an hour on a malformed AIMEAT_VAPID_SUBJECT (a space after "mailto:",
            // which Apple refuses and FCM does not) and could only see it by re-running the send by
            // hand, reading the fields the node had held all along. Reported 2026-09-15.
            const body = (err as { body?: unknown }).body;
            logger.warn(after.outcome === 'worn-out' ? 'Push notification failed, device removed after max failures' : 'Push notification failed', {
              ownerName, endpoint: sub.endpoint, statusCode, failures: after.failures,
              // The push service's own refusal, capped: it is a short JSON reason in every service
              // we speak to, and an unbounded body from a remote host does not belong in a log line.
              body: typeof body === 'string' ? body.slice(0, 500) : undefined,
              error: String(err),
            });
          }
          getStats()?.incrementTyped('push_failed', 'general');
        }
      };
      for (let i = 0; i < subs.length; i += DEVICES_AT_ONCE) {
        await Promise.all(subs.slice(i, i + DEVICES_AT_ONCE).map(deliver));
      }
      return delivered > 0;
    },

    async broadcastToOrganism(organismId, payload) {
      const organism = await storage.getOrganism(organismId);
      if (!organism) return 0;
      let sent = 0;
      for (const ghii of organism.members) {
        const ownerName = localAccountName(ghii);
        const ok = await this.sendNotification(ownerName, payload);
        if (ok) sent++;
      }
      return sent;
    },
  };
}
