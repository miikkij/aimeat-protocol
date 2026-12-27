/**
 * @file mailbox-notification.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Mailbox notification service -- notifies personal node owners when messages
 *   are queued, via web push and/or email channels with cooldown, quiet hours, and per-type filtering.
 * @structure
 *   - MailboxPushPayload, NotifyResult interfaces
 *   - isAllowedPushEndpoint() SSRF prevention helper
 *   - defaultPreferences() · notificationSettingsView() the settings answer, with whether the mail address is confirmed
 *   - MailboxNotificationService class (notify, clearCooldown, sendWebPush, sendEmail, isInQuietHours)
 * @usage
 *   import { MailboxNotificationService } from './mailbox-notification.js';
 *   const notifier = new MailboxNotificationService(config, storage, emailService);
 *   void notifier.notify(personalNodeId, mailboxItem);
 * @version-history
 *   v1.7.1 -- 2026-12-23 -- A mail that did not go out ends its window with its count, so the next mail that
 *     goes out starts a whole one (security review portion 37, change-prover).
 *   v1.7.0 -- 2026-12-22 -- The mail notice is an owner mail through mail-gate.ts: it goes to the address
 *     the account has confirmed and to no other. Both time limits are taken before the send and given
 *     back when nothing went out; the mail limit is kept in the node's storage and a reconnect does not
 *     clear it. A deactivated account gets no notice (security review portion 37, F-d9df1b509d,
 *     F-79e52d18c3).
 *   v1.0.0 -- 2026-04-20 -- Initial mailbox notification service with web push
 *   v1.1.0 -- 2026-05-01 -- Add email channel, notification templates, quiet hours
 *   v1.2.0 -- 2026-05-21 -- Add stats counter instrumentation (mailbox_notif_sent, mailbox_notif_failed, mailbox_notif_blocked)
 *   v1.3.0 -- 2026-07-02 -- Mailbox web push carries a click URL (/v1/profile?tab=nodes)
 *   v1.4.0 -- 2026-11-04 -- The email transport takes email.ts smtpTransportOptions(), with the SMTP time
 *     limits (codebase analysis 2026-11-03, HA stage 1).
 *   v1.5.0 -- 2026-12-09 -- The email transport is the node's own from email/node-transport.ts, so a node
 *     sending through Microsoft Graph (email.transport = graph) mails this notice the same way.
 *   v1.6.0 -- 2026-12-22 -- The web push goes through push-send.ts, the sender services/notifications/push.ts uses: the
 *     address is checked at connect, with a deadline and a bounded reply (security review portion 32,
 *     F-bdb03560f2).
 *   v1.6.1 -- 2026-12-23 -- The email's last lines are in the person's language and name the Notifications
 *     page, not an API call.
 */

import { createRequire } from 'node:module';
import type { AimeatConfig } from '../../config.js';
import type { Storage, GHIIRecord, MailboxItemRecord, PersonalPushSubscriptionRecord, NotificationPreferences } from '../../storage/interface.js';
import type { EmailService } from '../email.js';
import { logger } from '../../utils/logger.js';
import { deactivatedSince } from '../account/deactivated.js';
import { windowCounter } from '../ephemeral-claims.js';
import { sendMail } from '../mail-gate.js';
import { provenOwnerAddress } from '../email/owner-mail-address.js';
import { resolveTemplate } from '../notifications/templates.js';
import { emailTemplateLang } from '../email/templates.js';
import { getStats } from '../stats.js';
import { sendWebPush, settlePushFailure } from '../notifications/push-send.js';

const require = createRequire(import.meta.url);

/**
 * Mail notices sent per personal node inside email.rate_limit_min, counted in the node's storage: the
 * limit belongs to the mailbox, so neither a reconnect nor a restart starts it again.
 */
const mailNotices = windowCounter('mailbox-mail-notice');

export interface MailboxPushPayload {
  type: 'mailbox_alert';
  node_id: string;
  pending_count: number;
  highest_priority_type: string;
  oldest_item_age_minutes: number;
  operator_node: string;
  timestamp: string;
}

export interface NotifyResult {
  sent: boolean;
  channel?: string;
  reason?: string;
}

/** Allowed push service domains (SSRF prevention) */
const ALLOWED_PUSH_DOMAINS = [
  'fcm.googleapis.com',
  'updates.push.services.mozilla.com',
  'notify.windows.com',
  'push.apple.com',
  'web.push.apple.com',
];

export function isAllowedPushEndpoint(endpoint: string): boolean {
  try {
    const url = new URL(endpoint);
    return ALLOWED_PUSH_DOMAINS.some(domain =>
      url.hostname === domain || url.hostname.endsWith('.' + domain),
    );
  } catch {
    // eslint-disable-next-line aimeat/no-silent-catch -- the exception IS the answer here: the input is not of that shape
    return false;
  }
}

/**
 * The mail's last line, in the language of the person's own notification preferences; the endpoint
 * follows it. These settings are not on the Notifications page: no page holds them.
 */
const TURN_OFF: Record<string, string> = {
  en: 'To stop these emails, change the notification settings of your own server:',
  fi: 'Jos et halua näitä sähköposteja, muuta oman palvelimesi ilmoitusasetuksia:',
  es: 'Para dejar de recibir estos correos, cambia los ajustes de notificaciones de tu propio servidor:',
};

/** Default notification preferences for a new node */
export function defaultPreferences(personalNodeId: string, config: AimeatConfig): NotificationPreferences {
  return {
    personalNodeId,
    enabled: true,
    channels: ['web_push'],
    notifyTypes: [...config.pushNotifyTypes],
    cooldownMinutes: config.pushCooldownMin,
    quietHoursUtc: null,
    email: null,
  };
}

/** How a person confirms the address the notices go to, the end of both sentences below. */
const CONFIRM_HOW = 'You confirm an address on the Email page of your profile (/v1/profile?tab=email), or with POST /v1/ghii/email/verify and the code it mails.';

/**
 * What the settings routes answer about a node's notices (GET and PATCH
 * /v1/personal/anchor/:nodeId/notifications). `email_confirmed` says whether the stored address is the
 * one the owner's account has confirmed; `email_note` says in words where the mail goes when it is not.
 */
export async function notificationSettingsView(storage: Storage, ownerName: string, prefs: NotificationPreferences, isDefault: boolean) {
  const proven = prefs.email ? provenOwnerAddress(await storage.getGHIIByOwner(ownerName)) : null;
  const confirmed = !!prefs.email && !!proven && proven.toLowerCase().trim() === prefs.email.toLowerCase().trim();
  let note: string | null = null;
  if (prefs.email && !proven) {
    note = `No mail notice is sent yet: your account has no confirmed email address. Confirm ${prefs.email} as your account's address, and the notices start to arrive there. ${CONFIRM_HOW}`;
  } else if (prefs.email && !confirmed) {
    note = `The mail notices go to your account's confirmed address, not to ${prefs.email}. To get them at ${prefs.email}, make it your account's address and confirm it. ${CONFIRM_HOW}`;
  }
  return {
    personal_node_id: prefs.personalNodeId,
    enabled: prefs.enabled,
    channels: prefs.channels,
    notify_types: prefs.notifyTypes,
    cooldown_minutes: prefs.cooldownMinutes,
    quiet_hours_utc: prefs.quietHoursUtc,
    email: prefs.email,
    email_confirmed: confirmed,
    email_note: note,
    is_default: isDefault,
  };
}

export class MailboxNotificationService {
  private webpush: typeof import('web-push') | null = null;
  private cooldownMap = new Map<string, number>();

  constructor(
    private config: AimeatConfig,
    private storage: Storage,
    /** The node's mail service; without one the email channel sends nothing. */
    private email: EmailService | null = null,
  ) {
    if (config.pushEnabled && config.vapidPublicKey && config.vapidPrivateKey) {
      try {
        this.webpush = require('web-push') as typeof import('web-push');
        this.webpush.setVapidDetails(
          config.vapidSubject,
          config.vapidPublicKey,
          config.vapidPrivateKey,
        );
        logger.info('MailboxNotificationService: web-push initialized');
      } catch (err) {
        logger.warn('MailboxNotificationService: failed to initialize web-push', { error: String(err) });
      }
    }
  }

  /**
   * Notify the owner of a personal node that a message has been queued.
   * Fire-and-forget — callers should `void` this.
   */
  async notify(personalNodeId: string, mailboxItem: MailboxItemRecord): Promise<NotifyResult> {
    // The cooldown is taken before anything is sent, so items that arrive together send one notice
    // between them (F-79e52d18c3); `giveBack` restores it when nothing went out.
    let giveBack: (() => void) | null = null;
    try {
      const prefs = (await this.storage.getNotificationPreferences(personalNodeId))
        ?? defaultPreferences(personalNodeId, this.config);

      if (!prefs.enabled) {
        getStats()?.incrementTyped('mailbox_notif_blocked', 'disabled');
        return { sent: false, reason: 'notifications_disabled' };
      }

      if (!prefs.notifyTypes.includes(mailboxItem.type)) {
        return { sent: false, reason: 'type_not_configured' };
      }

      const ownerName = (await this.storage.getPersonalNode(personalNodeId))?.ownerName ?? null;
      if (await deactivatedSince(this.storage, ownerName)) {
        getStats()?.incrementTyped('mailbox_notif_blocked', 'account_deactivated');
        return { sent: false, reason: 'account_deactivated' };
      }

      // From here to the `set` below nothing is awaited, so two calls cannot both pass the check.
      const now = Date.now();
      const before = this.cooldownMap.get(personalNodeId);
      const cooldownMs = prefs.cooldownMinutes * 60_000;
      if (now - (before ?? 0) < cooldownMs) {
        getStats()?.incrementTyped('mailbox_notif_blocked', 'cooldown');
        return { sent: false, reason: 'cooldown_active' };
      }

      if (this.isInQuietHours(prefs)) {
        getStats()?.incrementTyped('mailbox_notif_blocked', 'quiet_hours');
        return { sent: false, reason: 'quiet_hours' };
      }

      this.cooldownMap.set(personalNodeId, now);
      giveBack = () => {
        if (this.cooldownMap.get(personalNodeId) !== now) return; // a reconnect cleared it, or a later notice holds it
        if (before === undefined) this.cooldownMap.delete(personalNodeId);
        else this.cooldownMap.set(personalNodeId, before);
      };

      const stats = await this.storage.getMailboxStats(personalNodeId);
      // Only fetch oldest item for age calculation (limit 1 to avoid loading all items)
      const oldestItems = await this.storage.listMailboxItems(personalNodeId, { limit: 1 });
      const oldestAge = oldestItems.length > 0
        ? Math.round((now - new Date(oldestItems[0].createdAt).getTime()) / 60_000)
        : 0;

      const payload: MailboxPushPayload = {
        type: 'mailbox_alert',
        node_id: personalNodeId,
        pending_count: stats.count,
        highest_priority_type: mailboxItem.type,
        oldest_item_age_minutes: oldestAge,
        operator_node: this.config.nodeId,
        timestamp: new Date().toISOString(),
      };

      // A DEFAULT NOW, WHERE IT USED TO BE A FALLBACK OVER A HOLE. `locale` is optional on the
      // record and absent means "this person expressed no preference", so English is the node's
      // answer. It was hiding something else until 2026-09-06: SQLite had no `locale` column, did
      // not write the field and did not read it back, so `?? 'en'` fired for EVERY owner on a
      // SQLite node however carefully they had chosen — and the upsert returned the caller's own
      // object, so the write looked like it took. That is fixed in the provider; this line now
      // means what it says.
      const locale = prefs.locale ?? 'en';
      let sentAny = false;
      const sentChannels: string[] = [];

      if (prefs.channels.includes('web_push') && this.webpush) {
        const subscriptions = await this.storage.listPersonalPushSubscriptions(personalNodeId);
        for (const sub of subscriptions) {
          const ok = await this.sendWebPush(sub, payload, locale);
          if (ok) { sentAny = true; sentChannels.push('web_push'); getStats()?.incrementTyped('mailbox_notif_sent', 'push'); }
        }
      }

      // Email channel. The stored address is what the owner typed; the mail goes to the address their
      // account has confirmed, because the typed one can be somebody else's (F-d9df1b509d).
      let notConfirmed = false;
      if (prefs.channels.includes('email') && prefs.email) {
        const account = ownerName ? await this.storage.getGHIIByOwner(ownerName) : null;
        if (provenOwnerAddress(account)) {
          const emailSent = await this.sendEmail(personalNodeId, account, payload, locale);
          if (emailSent) { sentAny = true; sentChannels.push('email'); getStats()?.incrementTyped('mailbox_notif_sent', 'email'); }
        } else {
          notConfirmed = true;
          getStats()?.incrementTyped('mailbox_notif_blocked', 'email_not_confirmed');
        }
      }

      if (sentAny) giveBack = null;

      const uniqueChannels = [...new Set(sentChannels)];
      return {
        sent: sentAny, channel: uniqueChannels.join(',') || undefined,
        ...(!sentAny && notConfirmed ? { reason: 'email_not_confirmed' } : {}),
      };
    } catch (err) {
      logger.error('MailboxNotificationService.notify failed', { personalNodeId, error: String(err) });
      return { sent: false, reason: 'internal_error' };
    } finally {
      giveBack?.();
    }
  }

  /**
   * Clear the cooldown when a node reconnects, so the next time it goes away the owner hears of new
   * work at once. The mail limit stays: it bounds how often this node mails one person.
   */
  clearCooldown(personalNodeId: string): void {
    this.cooldownMap.delete(personalNodeId);
  }

  private async sendWebPush(sub: PersonalPushSubscriptionRecord, payload: MailboxPushPayload, locale: string): Promise<boolean> {
    if (!this.webpush) return false;
    try {
      const tpl = await resolveTemplate(this.storage, 'web_push_mailbox', locale, {
        count: payload.pending_count,
        type: payload.highest_priority_type,
      });
      await sendWebPush(this.webpush, sub,
        JSON.stringify({
          title: tpl.title ?? 'AIMEAT: Pending messages',
          body: tpl.body,
          icon: '/icons/icon-192.png',
          tag: 'mailbox-alert',
          // The personal-node mailbox surface lives in the profile Nodes tab.
          url: '/v1/profile?tab=nodes',
          data: payload,
        }),
        3600,
      );
      await this.storage.updatePersonalPushSubscription(sub.id, {
        lastUsedAt: new Date().toISOString(),
        failureCount: 0,
      });
      logger.info('Web push notification sent', { nodeId: sub.personalNodeId, subId: sub.id });
      return true;
    } catch (err: unknown) {
      const { statusCode, body } = err as { statusCode?: number; body?: string };
      const after = await settlePushFailure(err, this.config.pushMaxFailures, {
        remove: () => this.storage.deletePersonalPushSubscription(sub.id),
        count: async () => {
          await this.storage.updatePersonalPushSubscription(sub.id, { failureCount: sub.failureCount + 1 });
          return { failures: sub.failureCount + 1, since: null };
        },
      });
      if (after.outcome === 'gone') {
        logger.info('Push subscription expired, removed', { subId: sub.id, nodeId: sub.personalNodeId });
      } else if (after.outcome === 'worn-out') {
        logger.warn('Push subscription removed after max failures', { subId: sub.id, failures: after.failures });
      } else {
        logger.warn('Push notification failed', {
          subId: sub.id, failureCount: after.failures, statusCode, body: body?.slice(0, 500), error: String(err),
        });
      }
      getStats()?.incrementTyped('mailbox_notif_failed', 'push');
      return false;
    }
  }

  private async sendEmail(personalNodeId: string, account: GHIIRecord | null, payload: MailboxPushPayload, locale: string): Promise<boolean> {
    if (!this.email?.enabled) return false;

    // One mail per personal node inside email.rate_limit_min, taken before the send. A send that did
    // not go out clears the counter, its window included: a window that began at a failed mail would end
    // too early for the next one. A call that finds the place taken leaves its count, which clears too.
    const windowMs = this.config.emailRateLimitMin * 60_000;
    const limited = windowMs > 0;
    if (limited && (await mailNotices.bump(personalNodeId, { windowMs })).count > 1) return false;

    let sent = false;
    try {
      const tpl = await resolveTemplate(this.storage, 'email_mailbox', locale, {
        count: payload.pending_count,
        type: payload.highest_priority_type,
        nodeId: payload.node_id,
        age: payload.oldest_item_age_minutes,
      });
      sent = await sendMail(this.email, { kind: 'owner', account }, {
        form: 'notification',
        subject: tpl.subject ?? `AIMEAT: ${payload.pending_count} pending message(s) for your AIMEAT`,
        body: [
          tpl.body,
          '',
          `${TURN_OFF[emailTemplateLang(locale)] ?? TURN_OFF.en} PATCH /v1/personal/anchor/${personalNodeId}/notifications`,
        ].join('\n'),
      }) === 'sent';
      if (sent) logger.info('Email notification sent', { personalNodeId });
      else getStats()?.incrementTyped('mailbox_notif_failed', 'email');
      return sent;
    } catch (err) {
      logger.error('Email notification failed', { personalNodeId, error: String(err) });
      getStats()?.incrementTyped('mailbox_notif_failed', 'email');
      return false;
    } finally {
      if (limited && !sent) await mailNotices.clear(personalNodeId);
    }
  }

  private isInQuietHours(prefs: NotificationPreferences): boolean {
    if (!prefs.quietHoursUtc) return false;
    const now = new Date();
    const currentMinutes = now.getUTCHours() * 60 + now.getUTCMinutes();

    const [startH, startM] = prefs.quietHoursUtc.start.split(':').map(Number);
    const [endH, endM] = prefs.quietHoursUtc.end.split(':').map(Number);
    const startMinutes = startH * 60 + startM;
    const endMinutes = endH * 60 + endM;

    if (startMinutes <= endMinutes) {
      return currentMinutes >= startMinutes && currentMinutes < endMinutes;
    } else {
      return currentMinutes >= startMinutes || currentMinutes < endMinutes;
    }
  }
}
