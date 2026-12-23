/**
 * @file mailbox-notification.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Mailbox notification service -- notifies personal node owners when messages
 *   are queued, via web push and/or email channels with cooldown, quiet hours, and per-type filtering.
 * @structure
 *   - MailboxPushPayload, NotifyResult interfaces
 *   - isAllowedPushEndpoint() SSRF prevention helper
 *   - MailboxNotificationService class (notify, clearCooldown, sendWebPush, sendEmail, isInQuietHours)
 * @usage
 *   import { MailboxNotificationService } from '../services/mailbox-notification.js';
 *   const notifier = new MailboxNotificationService(config, storage);
 *   void notifier.notify(personalNodeId, mailboxItem);
 * @version-history
 *   v1.0.0 -- 2026-04-20 -- Initial mailbox notification service with web push
 *   v1.1.0 -- 2026-05-01 -- Add email channel, notification templates, quiet hours
 *   v1.2.0 -- 2026-05-21 -- Add stats counter instrumentation (mailbox_notif_sent, mailbox_notif_failed, mailbox_notif_blocked)
 *   v1.3.0 -- 2026-07-02 -- Mailbox web push carries a click URL (/v1/profile?tab=nodes)
 *   v1.4.0 -- 2026-11-04 -- The email transport takes email.ts smtpTransportOptions(), with the SMTP time
 *     limits (codebase analysis 2026-11-03, HA stage 1).
 *   v1.5.0 -- 2026-12-09 -- The email transport is the node's own from email/node-transport.ts, so a node
 *     sending through Microsoft Graph (email.transport = graph) mails this notice the same way.
 *   v1.6.0 -- 2026-12-22 -- The web push goes through push-send.ts, the sender services/push.ts uses: the
 *     address is checked at connect, with a deadline and a bounded reply (security review portion 32,
 *     F-bdb03560f2).
 *   v1.6.1 -- 2026-12-23 -- The email's last lines are in the person's language and name the Notifications
 *     page, not an API call.
 */

import { createRequire } from 'node:module';
import type { AimeatConfig } from '../config.js';
import type { Storage, MailboxItemRecord, PersonalPushSubscriptionRecord, NotificationPreferences } from '../storage/interface.js';
import { logger } from '../utils/logger.js';
import { resolveTemplate } from './notifications/templates.js';
import { emailTemplateLang, emailText } from './email/templates.js';
import { getStats } from './stats.js';
import { sendWebPush, settlePushFailure } from './notifications/push-send.js';
import { createNodeTransport, graphSettingsMissing, nodeFromAddress } from './email/node-transport.js';

const require = createRequire(import.meta.url);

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

/** The mail's last line, in the language of the person's own notification preferences. */
const TURN_OFF: Record<string, string> = {
  en: 'You can turn these emails off on the Notifications page in AIMEAT.',
  fi: 'Voit poistaa nämä sähköpostit käytöstä AIMEATin Ilmoitukset-sivulla.',
  es: 'Puedes desactivar estos correos en la página Notificaciones de AIMEAT.',
};

/** Default notification preferences for a new node */
function defaultPreferences(personalNodeId: string, config: AimeatConfig): NotificationPreferences {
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

export class MailboxNotificationService {
  private webpush: typeof import('web-push') | null = null;
  private emailTransport: import('nodemailer').Transporter | null = null;
  private cooldownMap = new Map<string, number>();
  private emailCooldownMap = new Map<string, number>();

  constructor(
    private config: AimeatConfig,
    private storage: Storage,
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

    // Email transport (Phase 2): the node's own, SMTP or Microsoft Graph (email/node-transport.ts).
    const graphReady = config.emailTransport === 'graph' && graphSettingsMissing(config).length === 0;
    if (graphReady || (config.emailTransport !== 'graph' && config.smtpHost && config.smtpUser)) {
      try {
        this.emailTransport = createNodeTransport(config).transporter;
        logger.info('MailboxNotificationService: email transport initialized');
      } catch (err) {
        logger.warn('MailboxNotificationService: failed to initialize email transport', { error: String(err) });
      }
    }
  }

  /**
   * Notify the owner of a personal node that a message has been queued.
   * Fire-and-forget — callers should `void` this.
   */
  async notify(personalNodeId: string, mailboxItem: MailboxItemRecord): Promise<NotifyResult> {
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

      const now = Date.now();
      const lastNotified = this.cooldownMap.get(personalNodeId) ?? 0;
      const cooldownMs = prefs.cooldownMinutes * 60_000;
      if (now - lastNotified < cooldownMs) {
        getStats()?.incrementTyped('mailbox_notif_blocked', 'cooldown');
        return { sent: false, reason: 'cooldown_active' };
      }

      if (this.isInQuietHours(prefs)) {
        getStats()?.incrementTyped('mailbox_notif_blocked', 'quiet_hours');
        return { sent: false, reason: 'quiet_hours' };
      }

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

      // Email channel
      if (prefs.channels.includes('email') && prefs.email) {
        const emailSent = await this.sendEmail(personalNodeId, prefs.email, payload, locale);
        if (emailSent) { sentAny = true; sentChannels.push('email'); getStats()?.incrementTyped('mailbox_notif_sent', 'email'); }
      }

      if (sentAny) {
        this.cooldownMap.set(personalNodeId, now);
      }

      const uniqueChannels = [...new Set(sentChannels)];
      return { sent: sentAny, channel: uniqueChannels.join(',') || undefined };
    } catch (err) {
      logger.error('MailboxNotificationService.notify failed', { personalNodeId, error: String(err) });
      return { sent: false, reason: 'internal_error' };
    }
  }

  /** Clear cooldown when a node reconnects */
  clearCooldown(personalNodeId: string): void {
    this.cooldownMap.delete(personalNodeId);
    this.emailCooldownMap.delete(personalNodeId);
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

  private async sendEmail(personalNodeId: string, email: string, payload: MailboxPushPayload, locale: string): Promise<boolean> {
    if (!this.emailTransport) return false;

    // Check email-specific rate limit
    const now = Date.now();
    const lastEmail = this.emailCooldownMap.get(personalNodeId) ?? 0;
    const emailCooldownMs = this.config.emailRateLimitMin * 60_000;
    if (now - lastEmail < emailCooldownMs) {
      return false;
    }

    try {
      const tpl = await resolveTemplate(this.storage, 'email_mailbox', locale, {
        count: payload.pending_count,
        type: payload.highest_priority_type,
        nodeId: payload.node_id,
        age: payload.oldest_item_age_minutes,
      });
      await this.emailTransport.sendMail({
        from: nodeFromAddress(this.config),
        to: email,
        subject: tpl.subject ?? `AIMEAT: ${payload.pending_count} pending message(s) for your AIMEAT`,
        text: [
          tpl.body,
          '',
          '---',
          emailText(locale, 'footer'),
          TURN_OFF[emailTemplateLang(locale)] ?? TURN_OFF.en,
        ].join('\n'),
      });

      this.emailCooldownMap.set(personalNodeId, now);
      logger.info('Email notification sent', { personalNodeId, email: email.substring(0, 3) + '***' });
      return true;
    } catch (err) {
      logger.error('Email notification failed', { personalNodeId, error: String(err) });
      getStats()?.incrementTyped('mailbox_notif_failed', 'email');
      return false;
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
