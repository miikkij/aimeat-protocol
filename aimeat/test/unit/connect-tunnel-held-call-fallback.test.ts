/**
 * @file test/unit/connect-tunnel-held-call-fallback.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A call that waited for an enrolment, when the new credential is presented by a reconnect.
 *
 *   renewCredential() falls back to a new upgrade when the node does not take `attach`, or refuses it. The
 *   old socket stays open for RENEWAL_CLOSE_DELAY_MS, and the node still judges that socket on the OLD
 *   credential. The held call must not be sent on it as if it carried the new one: its refusal would count
 *   against the new credential and stop the client.
 * @usage pnpm exec vitest run test/unit/connect-tunnel-held-call-fallback.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { createServer } from 'node:http';
import { WebSocketServer } from 'ws';
import { ConnectTunnelClient } from '../../src/cli/connect/tunnel-client.js';
import { EnrolmentHold } from '../../src/cli/connect/tunnel-enrolment-hold.js';

const OPENER = 'concierge#alice@node';
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()!(); });

/** A node that judges a forwarded call on the credential its socket was opened with. */
async function startNode(multiplex: boolean) {
  const state = { revoked: 'none', upgrades: [] as string[], judged: [] as string[] };
  const http = createServer();
  const wss = new WebSocketServer({ server: http });
  wss.on('connection', (ws, req) => {
    const bearer = String(req.headers.authorization).replace('Bearer ', '');
    state.upgrades.push(bearer);
    ws.send(JSON.stringify({ type: 'welcome', payload: { multiplex, request_timeout_ms: 5_000, reconnect_hint: { base_ms: 20, max_ms: 100, jitter: false } } }));
    ws.on('message', (data) => {
      const f = JSON.parse(data.toString());
      if (f.type === 'attach') ws.send(JSON.stringify({ type: 'error', id: f.id, agent: f.agent, code: 'ATTACH_FAILED', message: 'That identity could not be attached.' }));
      if (f.type !== 'request') return;
      const dead = bearer === state.revoked;
      state.judged.push(`${bearer} ${dead ? 401 : 200}`);
      ws.send(JSON.stringify(dead
        ? { type: 'response', id: f.id, status: 401, body: { ok: false, error: { code: 'INVALID_TOKEN' } } }
        : { type: 'response', id: f.id, status: 200, body: { ok: true } }));
    });
  });
  await new Promise<void>(r => http.listen(0, '127.0.0.1', r));
  cleanups.push(() => { for (const c of wss.clients) c.terminate(); wss.close(); http.close(); });
  return { state, url: `http://127.0.0.1:${(http.address() as { port: number }).port}` };
}

describe('a call held during an enrolment whose new credential needs a reconnect', () => {
  it.each([['the node has no attach', false], ['the node refuses the attach', true]])('does not stop the client when %s', async (_name, multiplex) => {
    const { state, url } = await startNode(multiplex);
    let own = 'own-old';
    const failures: string[] = [];
    const client = new ConnectTunnelClient({ nodeUrl: url, gaii: OPENER, getToken: async () => own, onAuthFailure: (m) => failures.push(m) });
    cleanups.push(() => client.close());
    expect(await client.start()).toBe('online');

    let end!: () => void;
    client.holdVerdictsDuring(new Promise<void>(r => { end = r; }));
    // The node writes the new key: the old credential is refused from here on.
    state.revoked = 'own-old';
    const call = client.forward('GET', '/v1/memory');
    await sleep(50);
    own = 'own-new';
    expect(await client.renewCredential(OPENER)).toBe(true);
    end();
    // The enrolment is over and the old socket is still open: a new call meets the same refusal on it.
    const later = client.forward('GET', '/v1/memory');
    expect([(await call).status, (await later).status]).toEqual([200, 200]);
    await sleep(100);

    expect({ failures, upgrades: state.upgrades, online: client.isOnline(), judged: state.judged })
      .toEqual({ failures: [], upgrades: ['own-old', 'own-new'], online: true, judged: ['own-old 401', 'own-old 401', 'own-new 200', 'own-new 200'] });
  });

  it('answers the waiting call and reports no refusal when the client closes before the reconnect', async () => {
    const { state, url } = await startNode(false);
    let own = 'own-old';
    const failures: string[] = [];
    const client = new ConnectTunnelClient({ nodeUrl: url, gaii: OPENER, getToken: async () => own, onAuthFailure: (m) => failures.push(m) });
    expect(await client.start()).toBe('online');
    state.revoked = 'own-old';
    own = 'own-new';
    expect(await client.renewCredential(OPENER)).toBe(true);
    let answer: number | null = null;
    const call = client.forward('GET', '/v1/memory').then((r) => { answer = r.status; });
    await sleep(50);
    expect(answer).toBeNull();
    // Answered by the close itself, not by the end of the wait.
    await client.close();
    expect(answer).toBe(401);
    await call;
    expect(failures).toEqual([]);
  });
});

describe('two enrolments on one connector', () => {
  it('the second starts when the first has ended, a failed one included, and waits no longer than its limit', async () => {
    const hold = new EnrolmentHold();
    const order: string[] = [];
    const first = hold.inTurn(async () => { order.push('first'); await sleep(60); order.push('first ends'); throw new Error('refused'); }, 1_000);
    const second = hold.inTurn(async () => { order.push('second'); return 'moved'; }, 1_000);
    await expect(first).rejects.toThrow('refused');
    expect(await second).toBe('moved');
    expect(order).toEqual(['first', 'first ends', 'second']);

    hold.during(new Promise<void>(() => { /* an enrolment that never ends */ }));
    expect(await hold.inTurn(async () => 'moved', 50)).toBe('moved');
  });
});
