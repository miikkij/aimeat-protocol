/**
 * @file push.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Web-push subscription routes: register a device for the caller's owner, remove one
 *   device or all of them, send a self-targeted test notification, and expose the public VAPID key
 *   for client subscription.
 * @structure
 *   - POST   /v1/push/subscribe  — register one browser push subscription (device)
 *   - DELETE /v1/push/subscribe  — remove that device (`endpoint`), or every device of the owner
 *   - POST   /v1/push/test       — send a test push to the caller (deep-links to the Notifications tab)
 *   - GET    /v1/push/vapid-key  — public VAPID key (no auth)
 * @usage app.use(pushRouter(config, storage, pushService));
 * @version-history
 *   2027-01-02 — A registration without a body answers 400 VALIDATION_ERROR.
 *   2026-12-24 — A device a person's own browser registers is stored with its sign-in, so signing out
 *     ends it (security review, item 32.1).
 *   2026-12-22 — A registration has bounded sizes (services/notifications/push-devices.ts), names the agent that made
 *     it, and push:receive opens only a hosted app's own device (security review portion 32,
 *     F-63b2dd0aa4, F-4b7742f766, F-5c2785fe3a).
 *   2026-11-10 — The test push reads 'AIMEAT: test notification' / 'Notifications reach this device.' in
 *     the owner's language; 'Push notifications are working!' was the kind of text Chrome on Android flags.
 *   2026-10-15 — The requestedEndpoint comment says what the clients send now (feature-list audit #132).
 *   v1.3.0 — 2026-08-30 — GET /v1/push/subscriptions: the owner's devices, so the Notifications
 *     page can show and remove each one instead of only this browser.
 *   v1.2.0 — 2026-08-11 — Security audit H-8: the three mutating routes require the `push:manage`
 *     scope, and DELETE can name one device instead of clearing the account.
 *   v1.1.0 — 2026-08-10 — Security audit H-8: the subscription endpoint goes through validateOutboundUrl.
 *     It is a URL the node POSTs every notification to, unattended, and it was stored verbatim.
 *   v1.0.0 — 2026-04-15 — Initial push subscription routes.
 *   v1.1.0 — 2026-07-02 — Test push deep-links to /v1/profile?tab=notifications (the old
 *     /v1/portal/human/dashboard target never existed as a route).
 */
import { Router } from 'express';
import type { NextFunction, Request, Response } from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { tokenIssuedAt } from '../auth/credential-age.js';
import type { PushService } from '../services/notifications/push.js';
import { requireAuth, requireScope, requireAnyScope } from '../auth/middleware.js';
import { validateOutboundUrl } from '../utils/url-validator.js';
import { success, error } from '../middleware/envelope.js';
import { emitChange } from '../services/event-bus.js';
import { pushSubscriptionProblem } from '../services/notifications/push-devices.js';
import { ownerGhiiOf, resolveIdentity } from '../utils/gaii.js';

/**
 * SECURITY (audit H-8), and the reason this word is new rather than an existing one.
 *
 * These three routes decide where the person's notifications go. A subscription is an address the
 * node POSTs the body of every notification to, so a principal that can subscribe can read the
 * person's notification stream from then on. Until 2026-08-11 the routes carried requireAuth() and
 * nothing else, which put them inside reach of every agent token, every ecosystem app and every
 * app-grant token issued for the account.
 *
 * `notifications:send` was the near-miss candidate and is the wrong word: it says an app may PUSH a
 * message to the person, and an app that may speak to someone must not thereby be able to read
 * everything else spoken to them. So this is its own permission, in its own domain, and no existing
 * wildcard except `*` covers it.
 *
 * NOT GRANDFATHERED, deliberately, against the rule that a new required scope is handed to existing
 * agents at boot (services/scope/vocabulary-migration.ts, changelog 1.33.1). That rule protects a
 * capability agents actually exercise. This one they cannot: a push subscription is issued by a push
 * service to a browser's service worker, no MCP tool or liaison package reaches these routes, and an
 * agent that registers an endpoint here is performing the finding rather than doing its work. The
 * owner's own browser is unaffected either way, because requireScope lets an owner-role session
 * through on its role. An agent that genuinely needs this can be granted the word by its owner.
 */
const PUSH_SCOPE = 'push:manage';

/**
 * The word a published app holds to register ITS OWN device, and nothing else.
 *
 * An installed app is its own origin, so allowing notifications inside it produces a second, separate
 * endpoint, and what arrives there wears the app's name and icon rather than the node's. On iOS that
 * is the only way it ever does, because Safari ignores the icon in the payload.
 *
 * It opens exactly two doors, subscribe and unsubscribe, and both are fenced to the caller's own app:
 * the app a subscription belongs to is stamped from the GRANT, so this word can neither put a device
 * into another app's stream nor take one out of it. Listing every device the person has stays behind
 * `push:manage`, where an app has no business at all.
 */
const APP_PUSH_SCOPE = 'push:receive';

/**
 * The app this session IS, when it is one, as "owner/filename.html".
 *
 * From the token and never from the request: an app naming its own id in a body could put the
 * person's device into another app's stream, or quietly take it out of one. A person's own browser
 * and an agent have no app and get null, which is what a node-level subscription carries.
 */
function callerApp(req: Request): string | null {
  const auth = req.auth!;
  if (!auth.roles?.includes('app')) return null;
  return typeof auth.app === 'string' && auth.app ? auth.app : null;
}

/**
 * `push:receive` is about ONE APP's own device, and only a hosted app's session names an app. A caller
 * with no app acts on the node's own devices, which is what `push:manage` stands for, so it is asked
 * for that word (security review portion 32, F-5c2785fe3a).
 */
const manageUnlessApp = (req: Request, res: Response, next: NextFunction): void => {
  if (callerApp(req)) { next(); return; }
  requireScope(PUSH_SCOPE)(req, res, next);
};

/**
 * Which device the caller means. A client that knows which one it is names the endpoint, in the body
 * or the query: the profile page's Turn-off button and the admin Push tab's Unsubscribe both send
 * this browser's endpoint. A call that names nothing clears every device of the account, which is
 * what the routes did before they were per-device.
 */
function requestedEndpoint(req: Request): string | undefined {
  const fromBody = (req.body as { endpoint?: unknown } | undefined)?.endpoint;
  if (typeof fromBody === 'string' && fromBody) return fromBody;
  const fromQuery = req.query.endpoint;
  if (typeof fromQuery === 'string' && fromQuery) return fromQuery;
  return undefined;
}

export function pushRouter(config: AimeatConfig, storage: Storage, pushService: PushService): Router {
  const router = Router();

  // POST /v1/push/subscribe — Register push subscription
  router.post('/v1/push/subscribe', requireAuth(), requireAnyScope(PUSH_SCOPE, APP_PUSH_SCOPE), manageUnlessApp, async (req, res) => {
    try {
      // The owner claim of the caller's own token. Push rows are owner-scoped (one person, many
      // devices) rather than GHII-scoped, so this is the account layer on purpose; it is never read
      // from the request body, which is what keeps one principal out of another's stream.
      const ownerName = req.auth!.owner;
      const { endpoint, keys } = req.body ?? {};
      if (!endpoint || !keys?.p256dh || !keys?.auth) {
        res.status(400).json(error(config.nodeId, 'VALIDATION_ERROR', 'Missing endpoint or keys (p256dh, auth)'));
        return;
      }
      const problem = pushSubscriptionProblem(endpoint, keys);
      if (problem) {
        res.status(400).json(error(config.nodeId, 'VALIDATION_ERROR', problem));
        return;
      }
      // SECURITY (audit H-8): the endpoint is a URL this node will POST to, repeatedly, unattended,
      // with the body of every notification the owner receives. It was stored verbatim, so the
      // subscribe route was an unvalidated outbound target: point it at an internal address and the
      // node reaches it on the caller's behalf. Same guard as every other non-constant outbound URL.
      const endpointCheck = await validateOutboundUrl(String(endpoint));
      if (!endpointCheck.valid) {
        res.status(400).json(error(config.nodeId, 'INVALID_ENDPOINT',
          `That push endpoint is not a valid destination: ${endpointCheck.reason}`));
        return;
      }
      const app = callerApp(req);
      const principal = resolveIdentity(req.auth!, config.nodeId);
      // An agent or an outside app is written on the device it registers, so the device ends with it.
      const issued = tokenIssuedAt(req.auth!);
      const registrant = !app && principal !== ownerGhiiOf(principal)
        ? { registeredBy: principal, registeredCredentialIssuedAt: issued ? new Date(issued.ms).toISOString() : new Date().toISOString() } : null;
      const record = await pushService.subscribe(
        ownerName, { endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth } }, app, registrant,
        // The person's own sign-in: signing out of it ends this device (notifications/sign-out-devices.ts).
        !app && !registrant ? req.auth!.sessionId : null);
      res.status(201).json(success(config.nodeId, {
        subscription: {
          ownerName: record.ownerName, endpoint: record.endpoint, createdAt: record.createdAt,
          app: record.appId ?? null,
        },
      }, [
        { description: 'Test push notification', method: 'POST', url: '/v1/push/test' },
        { description: 'Unsubscribe this device', method: 'DELETE', url: '/v1/push/subscribe' },
      ]));
      emitChange('push');
    } catch (err) {
      res.status(500).json(error(config.nodeId, 'INTERNAL_ERROR', String(err)));
    }
  });

  // DELETE /v1/push/subscribe — Unsubscribe one device, or all of them
  /* GET /v1/push/subscriptions — the owner's devices. The endpoint's host names the browser family
   * (the push service is the browser's own), which is all the record knows about the device; the
   * endpoint itself comes back so a client can name the device it means on DELETE. */
  router.get('/v1/push/subscriptions', requireAuth(), requireScope(PUSH_SCOPE), async (req, res) => {
    const ownerName = req.auth!.owner as string;
    const subs = await storage.listPushSubscriptionsByOwner(ownerName);
    const family = (endpoint: string): string => {
      try {
        const host = new URL(endpoint).host;
        if (host.includes('google') || host.includes('fcm')) return 'chrome';
        if (host.includes('mozilla')) return 'firefox';
        if (host.includes('apple')) return 'safari';
        if (host.includes('windows') || host.includes('notify.windows')) return 'edge';
        return 'other';
      } catch { return 'other'; }
    };
    res.json(success(config.nodeId, {
      subscriptions: subs.map(s => ({ endpoint: s.endpoint, family: family(s.endpoint), created_at: s.createdAt, last_used_at: s.lastUsedAt })),
      total: subs.length,
    }));
  });

  router.delete('/v1/push/subscribe', requireAuth(), requireAnyScope(PUSH_SCOPE, APP_PUSH_SCOPE), manageUnlessApp, async (req, res) => {
    try {
      const ownerName = req.auth!.owner;
      const endpoint = requestedEndpoint(req);

      // AN APP TAKES BACK ITS OWN DEVICE AND NOTHING ELSE. Without this, `push:receive` would carry
      // the unnamed-endpoint form, which means "sign every device out", and one app could switch off
      // the person's notifications everywhere including the node's own. It must name an endpoint,
      // and that endpoint must be one this app registered.
      const app = callerApp(req);
      if (app) {
        if (!endpoint) {
          res.status(400).json(error(config.nodeId, 'ENDPOINT_REQUIRED',
            'Say which device to switch off. An app can switch off the one it registered, not every device you have.'));
          return;
        }
        const mine = (await storage.listPushSubscriptionsByOwner(ownerName))
          .some(s => s.endpoint === endpoint && s.appId === app);
        if (!mine) {
          // Absent and not-yours answer identically, so this cannot be used to ask which other apps
          // a person has allowed notifications in.
          res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No push subscription found'));
          return;
        }
      }

      const removed = await pushService.unsubscribe(ownerName, endpoint);
      if (!removed) {
        res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No push subscription found'));
        return;
      }
      res.json(success(config.nodeId, { unsubscribed: true, endpoint: endpoint ?? null }));
      emitChange('push');
    } catch (err) {
      res.status(500).json(error(config.nodeId, 'INTERNAL_ERROR', String(err)));
    }
  });

  // POST /v1/push/test — Send test notification to self (every registered device)
  router.post('/v1/push/test', requireAuth(), requireScope(PUSH_SCOPE), async (req, res) => {
    try {
      const ownerName = req.auth!.owner;
      const ok = await pushService.sendNotification(ownerName, {
        title: 'AIMEAT: test notification',
        body: 'Notifications reach this device.',
        i18n: { title: { key: 'push_test.title' }, body: { key: 'push_test.body' } },
        icon: '/icons/icon-192.png',
        url: '/v1/profile?tab=notifications',
        tag: 'test',
      });
      if (!ok) {
        res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No push subscription found or notification failed'));
        return;
      }
      res.json(success(config.nodeId, { sent: true }));
      emitChange('push');
    } catch (err) {
      res.status(500).json(error(config.nodeId, 'INTERNAL_ERROR', String(err)));
    }
  });

  // GET /v1/push/vapid-key — Public VAPID key for client subscription
  router.get('/v1/push/vapid-key', (_req, res) => {
    if (!config.vapidPublicKey) {
      res.status(503).json(error(config.nodeId, 'FEATURE_DISABLED', 'Push notifications not configured'));
      return;
    }
    res.json(success(config.nodeId, { vapidPublicKey: config.vapidPublicKey }));
  });

  return router;
}
