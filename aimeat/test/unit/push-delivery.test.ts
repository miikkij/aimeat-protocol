/**
 * @file push-delivery.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What one web push may cost the node and who still receives it, on a real SQLite storage
 *   and a real HTTPS receiver: the deadline, the bounded reply, the address check at connect, the
 *   failure count, the number of devices, one endpoint for one account, and the devices of a
 *   deactivated account or of an agent that is gone (security review portion 32).
 * @structure receiver with one behaviour per path · describes: one send · which devices are kept ·
 *   which devices receive
 * @usage cd aimeat && pnpm exec vitest run test/unit/push-delivery.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-23 — A kept connection the receiver closed. The deactivated account's test failed
 *     now and then on a busy machine, because its send met one (read ECONNRESET).
 *   v1.0.0 — 2026-12-22 — Initial (F-bdb03560f2, F-c2ad8746e3, F-63b2dd0aa4, F-37dd88f612, F-4b7742f766,
 *     and the push to a deactivated account's devices).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { createServer, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import type { Socket } from 'node:net';
import { createRequire } from 'node:module';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { createPushService, titleWithSender, type PushService } from '../../src/services/notifications/push.js';
import { PUSH_FAILING_MIN_MS } from '../../src/services/notifications/push-send.js';
import { loadConfig } from '../../src/config.js';
import { logger } from '../../src/utils/logger.js';
import { selfSignedLoopbackCert } from '../helpers/fake-push.js';

/** Names that resolve outside when they are checked and to loopback when a socket opens. */
const REBOUND = 'rebound.push.example';
vi.mock('node:dns/promises', async (orig) => {
  const real = await orig<typeof import('node:dns/promises')>();
  const lookup = async (host: string, opts: unknown) =>
    host === REBOUND ? [{ address: '93.184.216.34', family: 4 }] : (real.lookup as (h: string, o: unknown) => Promise<unknown>)(host, opts);
  return { ...real, default: { ...real, lookup }, lookup };
});

const dns = createRequire(import.meta.url)('node:dns') as typeof import('node:dns');
const webPush = createRequire(import.meta.url)('web-push') as typeof import('web-push');
const vapid = webPush.generateVAPIDKeys();
const NODE_ID = 'aimeat-local-001-dev';
const MAX_FAILURES = 3;
const config = {
  ...loadConfig().config, nodeId: NODE_ID, pushEnabled: true, pushMaxFailures: MAX_FAILURES,
  vapidPublicKey: vapid.publicKey, vapidPrivateKey: vapid.privateKey, vapidSubject: 'mailto:admin@test.example',
};
const PAYLOAD = { title: 'Soup', body: 'is ready' };

function browserKeys(): { p256dh: string; auth: string } {
  const spki = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).publicKey.export({ type: 'spki', format: 'der' }) as Buffer;
  return { p256dh: spki.subarray(spki.length - 65).toString('base64url'), auth: randomBytes(16).toString('base64url') };
}

let receiver: Server;
let port = 0;
const hits: string[] = [];
/** Requests the receiver closed the connection on, unanswered. */
const dropped: string[] = [];
/** Connections that have answered a request. */
const served = new WeakSet<Socket>();
const sockets = new Set<Socket>();
const env = { ...process.env };
let storage: SqliteStorage;
let push: PushService;
const endpoint = (path: string): string => `https://127.0.0.1:${port}${path}`;
const endpointsOf = async (owner: string): Promise<string[]> => (await storage.listPushSubscriptionsByOwner(owner)).map(s => s.endpoint);

beforeAll(async () => {
  process.env.AIMEAT_ALLOW_PRIVATE_EGRESS = 'true';
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
  receiver = createServer(selfSignedLoopbackCert(), (req, res) => {
    // A connection that has served a request is closed under the next one, and /drop closes every one.
    if (req.url?.startsWith('/drop') || (req.url?.startsWith('/closing') && served.has(req.socket))) {
      dropped.push(req.url);
      req.socket.destroy();
      return;
    }
    served.add(req.socket);
    hits.push(req.url ?? '');
    req.resume();
    req.on('end', () => {
      if (req.url?.startsWith('/silent')) return;                       // never answers
      if (req.url?.startsWith('/endless')) {                            // a refusal whose body has no end
        res.writeHead(500);
        const more = setInterval(() => res.write('x'.repeat(16 * 1024)), 5);
        res.on('close', () => clearInterval(more));
        return;
      }
      if (req.url?.startsWith('/moved')) { res.writeHead(302, { Location: endpoint('/target') }); res.end(); return; }
      res.writeHead(req.url?.startsWith('/boom') ? 500 : req.url?.startsWith('/gone') ? 410 : 201);
      res.end(req.url?.startsWith('/boom') ? '{"reason":"Boom"}' : '');
    });
  });
  receiver.on('connection', (s: Socket) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
  receiver.on('secureConnection', (s: Socket) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
  await new Promise<void>(r => receiver.listen(0, '127.0.0.1', r));
  port = (receiver.address() as AddressInfo).port;
});

afterAll(async () => {
  process.env = env;
  vi.restoreAllMocks();
  for (const s of sockets) s.destroy();
  await new Promise<void>(r => receiver.close(() => r()));
});

beforeEach(async () => {
  hits.length = 0;
  dropped.length = 0;
  storage = new SqliteStorage(':memory:');
  push = createPushService(config, storage);
  const now = new Date().toISOString();
  for (const name of ['alice', 'bob']) {
    await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: now });
  }
});

describe('one send', () => {
  it('reaches a real push service: delivered, stamped, and the failure count at 0', async () => {
    await push.subscribe('alice', { endpoint: endpoint('/ok'), keys: browserKeys() });
    expect(await push.sendNotification('alice', PAYLOAD)).toBe(true);
    expect(hits).toEqual(['/ok']);
    const [row] = await storage.listPushSubscriptionsByOwner('alice');
    expect(row.lastUsedAt).not.toBeNull();
    expect(row.failureCount).toBe(0);
  });

  it('a kept connection the push service has closed costs no notice: it is sent again on a new one', async () => {
    await push.subscribe('alice', { endpoint: endpoint('/closing'), keys: browserKeys() });
    // The first send leaves its connection open. The second meets it closed.
    for (let i = 0; i < 2; i++) expect(await push.sendNotification('alice', PAYLOAD)).toBe(true);
    expect(dropped).toContain('/closing');
    expect(hits).toEqual(['/closing', '/closing']);
    expect((await storage.listPushSubscriptionsByOwner('alice'))[0].failureCount).toBe(0);
  });

  it('a push service that closes every connection is asked twice, and that is one failure', async () => {
    await push.subscribe('alice', { endpoint: endpoint('/drop'), keys: browserKeys() });
    expect(await push.sendNotification('alice', PAYLOAD)).toBe(false);
    expect(dropped).toEqual(['/drop', '/drop']);
    expect((await storage.listPushSubscriptionsByOwner('alice'))[0].failureCount).toBe(1);
  });

  it('a push service that never answers ends at the deadline, and the other devices receive', async () => {
    await push.subscribe('alice', { endpoint: endpoint('/silent'), keys: browserKeys() });
    await push.subscribe('alice', { endpoint: endpoint('/ok'), keys: browserKeys() });
    // Without the deadline this call never returns, and the test ends at its own time limit.
    expect(await push.sendNotification('alice', PAYLOAD)).toBe(true);
    expect(hits.sort()).toEqual(['/ok', '/silent']);
  }, 20_000);

  it('a refusal whose body never ends is read only up to its limit', async () => {
    await push.subscribe('alice', { endpoint: endpoint('/endless'), keys: browserKeys() });
    const warn = vi.spyOn(logger, 'warn');
    expect(await push.sendNotification('alice', PAYLOAD)).toBe(false);
    // A read that waited for the end is cut off by the deadline and has no words of the refusal.
    const logged = warn.mock.calls as unknown as [string, { body?: string } | undefined][];
    expect(logged.map(([, meta]) => meta?.body)).toContain('x'.repeat(500));
    warn.mockRestore();
  }, 20_000);

  it('a name that resolves to an inside address when the socket opens is not connected to', async () => {
    process.env.AIMEAT_ALLOW_PRIVATE_EGRESS = 'false';
    vi.spyOn(dns, 'lookup').mockImplementation(((host: string, opts: { all?: boolean }, cb: (...a: unknown[]) => void) => {
      if (opts.all) cb(null, [{ address: '127.0.0.1', family: 4 }]); else cb(null, '127.0.0.1', 4);
    }) as never);
    try {
      await push.subscribe('alice', { endpoint: `https://${REBOUND}:${port}/inside`, keys: browserKeys() });
      expect(await push.sendNotification('alice', PAYLOAD)).toBe(false);
      expect(hits).toEqual([]);
    } finally {
      vi.restoreAllMocks();
      process.env.AIMEAT_ALLOW_PRIVATE_EGRESS = 'true';
    }
  }, 20_000);

  it('a redirect is not followed', async () => {
    await push.subscribe('alice', { endpoint: endpoint('/moved'), keys: browserKeys() });
    expect(await push.sendNotification('alice', PAYLOAD)).toBe(false);
    expect(hits).toEqual(['/moved']);
  });

  it('a device that failed for a week and pushMaxFailures times in a row is removed, and a delivery starts both over', async () => {
    const weekAgo = new Date(Date.now() - PUSH_FAILING_MIN_MS - 60_000).toISOString();
    await push.subscribe('alice', { endpoint: endpoint('/boom'), keys: browserKeys() });
    await storage.markPushSubscriptionFailed('alice', endpoint('/boom'), weekAgo);
    await storage.markPushSubscriptionDelivered('alice', endpoint('/boom'), new Date().toISOString());
    const [row] = await storage.listPushSubscriptionsByOwner('alice');
    expect([row.failureCount, row.failingSince]).toEqual([0, null]);
    await storage.markPushSubscriptionFailed('alice', endpoint('/boom'), weekAgo);
    for (let i = 2; i < MAX_FAILURES; i++) await push.sendNotification('alice', PAYLOAD);
    expect(await endpointsOf('alice')).toEqual([endpoint('/boom')]);
    await push.sendNotification('alice', PAYLOAD);
    expect(await endpointsOf('alice')).toEqual([]);
  });

  it('an outage of the push service removes no device, however many notices come during it', async () => {
    await push.subscribe('alice', { endpoint: endpoint('/boom'), keys: browserKeys() });
    for (let i = 0; i < MAX_FAILURES * 3; i++) await push.sendNotification('alice', PAYLOAD);
    expect(await endpointsOf('alice')).toEqual([endpoint('/boom')]);
  });

  it('a send that finds no address does not count: the node may be offline, not the device', async () => {
    const lost = 'https://no-such-host.invalid/x';
    await push.subscribe('alice', { endpoint: lost, keys: browserKeys() });
    for (let i = 0; i <= MAX_FAILURES; i++) await push.sendNotification('alice', PAYLOAD);
    expect(await endpointsOf('alice')).toEqual([lost]);
  }, 20_000);
});

describe('which devices are kept', () => {
  it('past the limit the oldest device that never received goes, and a device in use stays', async () => {
    const used = endpoint('/phone');
    await storage.createPushSubscription({ ownerName: 'alice', endpoint: used, keys: browserKeys(), createdAt: '2026-01-01T00:00:00.000Z', lastUsedAt: null });
    await storage.markPushSubscriptionDelivered('alice', used, '2026-01-02T00:00:00.000Z');
    const keys = browserKeys();
    for (let i = 0; i < 52; i++) await push.subscribe('alice', { endpoint: endpoint(`/d${i}`), keys });
    const kept = await endpointsOf('alice');
    expect(kept).toHaveLength(50);
    expect(kept).toContain(used);
    expect(kept).toContain(endpoint('/d51'));
    expect(kept).not.toContain(endpoint('/d0'));
  });

  it('an app\'s devices are counted apart from the person\'s own', async () => {
    const keys = browserKeys();
    await push.subscribe('alice', { endpoint: endpoint('/own'), keys });
    for (let i = 0; i < 52; i++) await push.subscribe('alice', { endpoint: endpoint(`/a${i}`), keys }, 'bob/club.html');
    const rows = await storage.listPushSubscriptionsByOwner('alice');
    expect(rows.filter(s => !s.appId).map(s => s.endpoint)).toEqual([endpoint('/own')]);
    expect(rows.filter(s => s.appId)).toHaveLength(50);
  });

  it('a browser registered for another account leaves the first', async () => {
    const keys = browserKeys();
    await push.subscribe('alice', { endpoint: endpoint('/shared'), keys });
    await push.subscribe('alice', { endpoint: endpoint('/alices-phone'), keys: browserKeys() });
    await push.subscribe('bob', { endpoint: endpoint('/shared'), keys });
    expect(await endpointsOf('bob')).toEqual([endpoint('/shared')]);
    expect(await endpointsOf('alice')).toEqual([endpoint('/alices-phone')]);
  });

  it('the address alone, without the browser\'s key, takes no device from anyone', async () => {
    await push.subscribe('alice', { endpoint: endpoint('/phone'), keys: browserKeys() });
    await push.subscribe('bob', { endpoint: endpoint('/phone'), keys: browserKeys() });
    expect(await endpointsOf('alice')).toEqual([endpoint('/phone')]);
  });
});

describe('which devices receive', () => {
  it('none while the account is deactivated, and the same devices again when it is opened', async () => {
    await push.subscribe('alice', { endpoint: endpoint('/ok'), keys: browserKeys() });
    await storage.updateOwner('alice', { disabledAt: new Date().toISOString() });
    expect(await push.sendNotification('alice', PAYLOAD)).toBe(false);
    expect(hits).toEqual([]);
    await storage.updateOwner('alice', { disabledAt: null } as never);
    expect(await push.sendNotification('alice', PAYLOAD)).toBe(true);
    expect(hits).toEqual(['/ok']);
  });

  it('a device an agent registered receives while the agent may manage push, and goes with the agent', async () => {
    const gaii = `helper#alice@${NODE_ID}`;
    const now = new Date().toISOString();
    await storage.createAgent({
      name: 'helper', owner: 'alice', gaii, publicKey: 'pk', trustScore: 50, morselBalance: 0,
      capabilities: [], defaultScopes: ['push:manage'], createdAt: now, lastSeen: now,
    } as never);
    await push.subscribe('alice', { endpoint: endpoint('/agent'), keys: browserKeys() }, null, { registeredBy: gaii, registeredCredentialIssuedAt: now });
    await push.subscribe('alice', { endpoint: endpoint('/own'), keys: browserKeys() });
    await push.sendNotification('alice', PAYLOAD);
    expect(hits.sort()).toEqual(['/agent', '/own']);

    hits.length = 0;
    await storage.updateAgent(gaii, { defaultScopes: ['memory:read'] });
    await push.sendNotification('alice', PAYLOAD);
    expect(hits).toEqual(['/own']);
    expect((await endpointsOf('alice')).sort()).toEqual([endpoint('/agent'), endpoint('/own')]);

    hits.length = 0;
    await storage.deleteAgent(gaii);
    await push.sendNotification('alice', PAYLOAD);
    expect(hits).toEqual(['/own']);
    expect(await endpointsOf('alice')).toEqual([endpoint('/own')]);
  });
});

describe('who the push says it is from', () => {
  it('names the sender although its name is a word of the title', () => {
    expect(titleWithSender('Your bank asks: confirm the mail', 'mail')).toBe('mail: Your bank asks: confirm the mail');
    expect(titleWithSender('Mailbox is full', 'mail')).toBe('mail: Mailbox is full');
  });

  it('names a sender whose name is also the first word of a sentence', () => {
    expect(titleWithSender('Mail has 3 new', 'mail')).toBe('mail: Mail has 3 new');
    expect(titleWithSender('You must confirm your account', 'you')).toBe('you: You must confirm your account');
  });

  it('does not name it twice when the title already names it as the sender', () => {
    expect(titleWithSender('Mail: 3 new', 'mail')).toBe('Mail: 3 new');
    expect(titleWithSender('Mail', 'mail')).toBe('Mail');
  });
});
