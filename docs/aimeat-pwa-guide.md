# Installed web apps and push notifications

The AIMEAT web interface can use a web app manifest and a service worker.
The current worker provides notifications, share-sheet intake and an offline page.
It does not cache API responses or queue arbitrary API writes for later replay.

Sources: [the service worker](../aimeat/public/sw.js),
[static routing](../aimeat/src/server-bootstrap/static-files.ts),
[push routes](../aimeat/src/routes/push.ts) and
[app-origin discovery](../aimeat/src/routes/subdomain-origin-docs.ts).

## What happens offline

The worker pre-caches `/offline.html` and its script. A failed page navigation shows that
page, except for an app's address (`/v1/apps/...`), which the worker leaves to the browser.
The page has a note box: a note written there waits on the device and moves to the chat when
the connection returns. The worker does not store authenticated documents, API results or
other static assets as an offline copy of the system. Reconnect before performing work that
needs the node.

A share-sheet POST to `/share-target` is a separate intake flow. The worker stores
that incoming content and sends the user to the chat. This is not a general API retry queue.

When changing the offline page, update the worker's `OFFLINE_CACHE` version as
described in the worker source.

## Push configuration

The node reads these settings in [config.ts](../aimeat/src/config.ts):

| Variable | Purpose |
|---|---|
| `AIMEAT_PUSH_ENABLED` | Push switch, defaults to true |
| `AIMEAT_VAPID_PUBLIC_KEY` | VAPID public key |
| `AIMEAT_VAPID_PRIVATE_KEY` | VAPID private key |
| `AIMEAT_VAPID_SUBJECT` | Contact URI for the push service |
| `AIMEAT_PUSH_NOTIFY_TYPES` | A person's own server only: the kinds of waiting message its owner is told of, until the owner changes them |
| `AIMEAT_PUSH_COOLDOWN_MIN` | A person's own server only: minutes between two such notices, until the owner changes them |
| `AIMEAT_PUSH_MAX_SUBSCRIPTIONS_PER_NODE` | A person's own server only: how many push subscriptions one server has |
| `AIMEAT_PUSH_MAX_FAILURES` | A device that fails this many times in a row is removed |

The number of devices of one account is not a setting: `MAX_PUSH_DEVICES` in
[push-devices.ts](../aimeat/src/services/notifications/push-devices.ts) limits the node's own
notices and each app separately, and past it the least used device goes.

Push also requires browser permission and a valid subscription. The setting alone
does not prove delivery. Use the current [configuration reference](b-config.md)
and the node's admin settings for resolved values.

## Subscription API

| Method | Path | Purpose |
|---|---|---|
| GET | `/v1/push/vapid-key` | Read the public key |
| POST | `/v1/push/subscribe` | Register a browser subscription |
| DELETE | `/v1/push/subscribe` | Remove the device the `endpoint` names, or every device when none is named |
| GET | `/v1/push/subscriptions` | List the owner's devices |
| POST | `/v1/push/test` | Send a test notification to every device the owner registered for the node's own notices; 404 when none is registered or no device accepted it |

Use [OpenAPI](../openapi.yaml) for body fields and errors. Subscription management
and the test send use `push:manage`. Hosted apps can request `push:receive` to register and remove
their own subscription. An app cannot remove all of an owner's subscriptions.

A browser that signs out stops receiving: signing out ends the devices that sign-in registered.
A device an agent registered receives only while that agent exists, is not stopped and holds
`push:manage`. A deactivated account receives nothing until it is opened again.

## Hosted apps

A hosted app has its own origin, manifest and worker. Its notifications use the
app's identity. Use the served `AIMEAT.push` SDK and the app's granted permissions.
The main site's worker is not a replacement for an app's worker.

## Removed guidance

Earlier versions of this page described API caching, background mutation replay and
PWA-specific environment variables for cache TTL, names, colours and offline-page paths.
Those instructions do not describe the current implementation.
