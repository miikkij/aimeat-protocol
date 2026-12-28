/**
 * @file test/unit/own-computers-end.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The three acts that end the person's own sign-ins (a password reset, a password change and
 *   "sign out everywhere") also end what the person's computers may do in the account
 *   (services/owner/own-computers.ts), through the real routes: a home computer loses its permission, stays
 *   joined, the person is told which one it was, and they allow it again. Beside it, what stays: a computer
 *   of another person, an act that was refused, and an account with no home computer gets no notice.
 * @usage cd aimeat && pnpm exec vitest run test/unit/own-computers-end.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (Jouni, 2026-12-28).
 */
import { createHash, randomBytes, randomInt } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

import { moveWorld, type MovePerson, type MoveWorld } from '../helpers/home-move-nodes.js';
import { generateKeyPair, sign } from '../../src/auth/keypair.js';
import { registerRecoveryRoutes } from '../../src/routes/ghii/recovery.js';
import { authRouter } from '../../src/routes/auth.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { hashPassword } from '../../src/services/sign-in/password.js';
import type { EmailService } from '../../src/services/email.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { approveHomeAccount, homeAccountFor } from '../../src/services/home-link/account-access.js';
import { accountRequestText, encodeAccountRequest } from '../../src/services/home-link-record/account-contract.js';
import { homeComputers } from '../../src/services/home-link-record/store.js';
import { recordPeerOrigin } from '../../src/services/peer/origin.js';
import { homeUrlOf } from '../../src/utils/home-route.js';

let w: MoveWorld;
let server: http.Server;
let base = '';
let signedIn = '';
const mailer = { enabled: true, sendRaw: async () => true } as unknown as EmailService;

beforeAll(async () => {
  w = await moveWorld('computers');
  const { config } = w.depsH();
  const app = express();
  app.use(express.json());
  // Stands for the sign-in: the person named in `signedIn`, in a session of their own.
  app.use((req, _res, next) => {
    if (signedIn) req.auth = { sub: signedIn, owner: signedIn, roles: ['owner'], scopes: [], sessionId: 'here' } as never;
    next();
  });
  const router = express.Router();
  registerRecoveryRoutes(router, config, w.h, mailer);
  app.use(router);
  app.use(authRouter(config, w.h));
  server = http.createServer(app);
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 60_000);
afterAll(async () => { await new Promise<void>(r => server.close(() => r())); await w.close(); });

/** A home computer joined to `p`'s account, whose home account the person allowed; `ask` is a call of it. */
async function homeComputer(p: MovePerson, name: string) {
  const id = `hc_${randomBytes(8).toString('hex')}`;
  const node = `aimeat-desk-${id.slice(3, 9)}`;
  const keys = await generateKeyPair();
  const peer = { nodeId: node, url: homeUrlOf(id), publicKey: keys.publicKey, status: 'active', tier: 'home' } as PeerInfo;
  w.peersH.set(node, peer);
  const at = new Date().toISOString();
  await recordPeerOrigin(w.h, { nodeId: node, source: 'home-computer', by: p.h, url: peer.url, publicKey: keys.publicKey, requestedAt: at } as never);
  await homeComputers(w.h).update(p.h, id, () => ({ id, name, node_id: node, approved_at: at }));
  const home = { ghii: `${p.name}@${node}`, created_at: '2026-01-01T00:00:00.000Z' };
  const allow = async () => {
    const r = { to: w.H, node_id: node, ...home, at: new Date().toISOString() };
    const caller = callerFromAuth({ sub: p.name, owner: p.name, roles: ['owner'], scopes: [] }, w.H, w.h);
    return approveHomeAccount(w.depsH(), caller, encodeAccountRequest({ ...r, signature: await sign(keys.privateKey, accountRequestText(r)) }), { write: true, notes: true, messages: false });
  };
  expect((await allow()).ok).toBe(true);
  return { id, allow, ask: () => homeAccountFor(w.depsH(), peer, { ...home, tool: 'aimeat_workspace_read' }) };
}

const send = async (method: string, path: string, body?: unknown) => {
  const r = await fetch(`${base}${path}`, { method, headers: { 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return r.status;
};
const told = async (p: MovePerson) => (await w.h.listMemory(p.h, { prefix: 'notif.' }))
  .map(r => r.value as { type?: string; body?: string; link?: string }).filter(v => v.type === 'home_account_ended');

const OLD = 'Old-Passw0rd-x', NEW = 'New-Passw0rd-y';
const withPassword = async (p: MovePerson) => { await w.h.updateGHII(p.h, { passwordHash: await hashPassword(OLD) }); };

const ACTS: [string, (p: MovePerson) => Promise<number>][] = [
  ['a password reset', async (p) => {
    signedIn = '';
    const code = String(randomInt(100000, 999999));
    const now = Date.now();
    await w.h.createEmailVerification({
      id: `code-${p.name}`, ownerName: p.name, emailHash: '', code: createHash('sha256').update(code).digest('hex'), purpose: 'password_reset', status: 'pending', attempts: 0,
      expiresAt: new Date(now + 600_000).toISOString(), createdAt: new Date(now).toISOString(), verifiedAt: null,
    } as never);
    return send('POST', '/v1/ghii/password/reset', { username: p.name, code, newPassword: NEW });
  }],
  ['a password change', async (p) => { signedIn = p.name; return send('POST', '/v1/ghii/password/change', { current_password: OLD, new_password: NEW }); }],
  ['"sign out everywhere"', async (p) => { signedIn = p.name; return send('DELETE', '/v1/auth/sessions'); }],
];

describe.each(ACTS)('%s', (name, act) => {
  const who = `p${ACTS.findIndex(a => a[0] === name)}`;
  it('ends the permission of the home computer, which stays joined, and says so to the person, who allows it again', async () => {
    const [me, other] = [await w.person(`${who}me`), await w.person(`${who}other`)];
    await withPassword(me);
    const [desk, theirs] = [await homeComputer(me, 'Desk'), await homeComputer(other, 'Laptop')];
    expect((await desk.ask()).ok).toBe(true);
    expect(await act(me)).toBe(200);
    expect(await desk.ask()).toMatchObject({ ok: false, status: 403, code: 'HOME_ACCOUNT_NOT_CONNECTED' });
    expect((await homeComputers(w.h).get(me.h, desk.id))?.name).toBe('Desk');
    const notices = await told(me);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ body: expect.stringContaining('Desk'), link: '/v1/profile#dataWallet' });
    // Another person's computer keeps its permission, and nobody writes to them.
    expect((await theirs.ask()).ok).toBe(true);
    expect(await told(other)).toEqual([]);
    expect((await desk.allow()).ok).toBe(true);
    expect((await desk.ask()).ok).toBe(true);
  });

  it('writes no notice when no computer had the permission', async () => {
    const me = await w.person(`${who}none`);
    await withPassword(me);
    expect(await act(me)).toBe(200);
    expect(await told(me)).toEqual([]);
  });
});

it('usage: a refused password change ends nothing', async () => {
  const me = await w.person('refusedone');
  await withPassword(me);
  const desk = await homeComputer(me, 'Desk');
  signedIn = me.name;
  expect(await send('POST', '/v1/ghii/password/change', { current_password: 'Wrong-Passw0rd-1', new_password: NEW })).toBe(401);
  expect((await desk.ask()).ok).toBe(true);
  expect(await told(me)).toEqual([]);
});
