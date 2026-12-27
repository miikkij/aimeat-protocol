/**
 * @file home-link.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The connection of a person's home computer (services/home-link/): which requests a home
 *   computer answers, which headers cross, what a request to join must be, and how the joined node's end
 *   ends a request that cannot be answered. The whole path between two nodes is test/e2e-home-computer.ts.
 * @usage pnpm exec vitest run test/unit/home-link.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (a home computer joins an AIMEAT on the internet).
 */
import { EventEmitter } from 'node:events';
import type { WebSocket } from 'ws';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { generateKeyPair, sign } from '../../src/auth/keypair.js';
import { HomeConnection } from '../../src/services/home-link/internal/connection.js';
import {
  computerNameOk, decodeJoinRequest, encodeJoinRequest, homeAnswers, JOIN_WINDOW_MS, joinRequestText, MAX_IN_FLIGHT, MAX_REQUEST_BYTES,
  MAX_UNREAD_BYTES, requestHeaders, SILENT_MS,
} from '../../src/services/home-link-record/contract.js';
import { decodeFrame, encodeFrame, pairsOf } from '../../src/services/home-link/internal/frames.js';
import { readJoinRequest } from '../../src/services/home-link/ops.js';
import { federationBaseUrl, homeFetch, homeHostOf, homeIdOf, homeUrlOf, setHomeTransport, setOwnHomeLink } from '../../src/utils/home-route.js';

const ID = 'hc_0123456789abcdef';

describe('what a home computer answers', () => {
  it('answers what a peer asks: messages, files, work and the public offering', () => {
    for (const [m, p] of [
      ['POST', '/v1/federation/message'], ['POST', '/v1/federation/storage/grant'], ['GET', '/v1/download/abc'], ['POST', '/v1/federation/work'],
      ['GET', '/v1/actions/read/claude%23bob%40home'], ['POST', '/v1/federation/heartbeat'], ['GET', '/.well-known/aimeat'],
    ]) expect(homeAnswers(m, p, []), `${m} ${p}`).toBe(true);
  });

  it('answers nothing else, however the path is written', () => {
    for (const [m, p] of [
      ['GET', '/v1/memory'], ['POST', '/v1/ghii/login'], ['GET', '/v1/admin/config'], ['DELETE', '/v1/home-link'], ['POST', '/v1/mcp'],
      ['POST', '/v1/federation/settlement'], ['POST', '/v1/federation/memory-sync'], ['POST', '/v1/federation/route'],
      ['GET', '/v1/federation/message'], ['POST', '/v1/federation/message/../../admin/config'], ['GET', '/v1/download/a%2Fb'], ['GET', '/v1/download/..'],
      ['GET', '//v1/download/a'], ['GET', '/v1/download/%2e%2e'], ['GET', 'v1/download/a'], ['GET', '/v1/download/a\\b'],
    ]) expect(homeAnswers(m, p, []), `${m} ${p}`).toBe(false);
  });

  it('answers a relayed read of the public offering only with a relay claim, and never a relayed write', () => {
    const claim = [['X-Relay-Claim', 'x']] as const;
    expect(homeAnswers('GET', '/v1/catalogue?q=a', claim)).toBe(true);
    expect(homeAnswers('GET', '/v1/catalogue?q=a', [])).toBe(false);
    expect(homeAnswers('GET', '/v1/memory', claim)).toBe(false);
    expect(homeAnswers('POST', '/v1/agents', claim)).toBe(false);
  });

  it('carries the signature headers and no sign-in', () => {
    const kept = requestHeaders([['Authorization', 'Bearer x'], ['Cookie', 'a=b'], ['X-Forwarded-For', '127.0.0.1'], ['Host', 'x'], ['X-Signature', 's'], ['Content-Type', 'application/json'], ['X-Relay-Claim', 'c']]);
    expect(kept).toEqual([['x-signature', 's'], ['content-type', 'application/json'], ['x-relay-claim', 'c']]);
  });
});

describe('a request to join', () => {
  const make = async (over: Partial<Record<'to' | 'node_id' | 'name' | 'at', string>> = {}) => {
    const keys = await generateKeyPair();
    const r = { to: 'online', node_id: 'home', public_key: keys.publicKey, name: 'Laptop', at: new Date().toISOString(), ...over };
    return { ...r, signature: await sign(keys.privateKey, joinRequestText(r)) };
  };

  it('is read back whole, and accepted when it is signed, fresh and for this node', async () => {
    const r = await make();
    expect(decodeJoinRequest(encodeJoinRequest(r))).toEqual(r);
    expect(await readJoinRequest('online', encodeJoinRequest(r))).toEqual({ ok: true, request: r });
  });

  it('is refused when it is for another node, changed, old, or not a request', async () => {
    const r = await make();
    const code = async (text: string, now?: number) => { const a = await readJoinRequest('online', text, now); return a.ok ? 'ok' : a.code; };
    expect(await code(encodeJoinRequest(await make({ to: 'other' })))).toBe('JOIN_REQUEST_ELSEWHERE');
    expect(await code(encodeJoinRequest({ ...r, name: 'Other' }))).toBe('JOIN_REQUEST_INVALID');
    expect(await code(encodeJoinRequest({ ...r, public_key: (await generateKeyPair()).publicKey }))).toBe('JOIN_REQUEST_INVALID');
    expect(await code(encodeJoinRequest(r), Date.now() + JOIN_WINDOW_MS + 1_000)).toBe('JOIN_REQUEST_EXPIRED');
    expect(await code(encodeJoinRequest(await make({ at: 'yesterday' })))).toBe('JOIN_REQUEST_EXPIRED');
    expect(await code(encodeJoinRequest(await make({ node_id: 'a b' })))).toBe('JOIN_REQUEST_INVALID');
    for (const text of ['', 'x', '{}', Buffer.from('[1,2,3,4,5,6]').toString('base64url'), 'A'.repeat(2001)]) expect(await code(text)).toBe('JOIN_REQUEST_INVALID');
  });

  it('names the computer on one visible line', () => {
    expect(computerNameOk('Alice\'s laptop')).toBe(true);
    for (const name of ['', ' a', 'a\nb', 'a\u202Eb', 'x'.repeat(81)]) expect(computerNameOk(name)).toBe(false);
  });
});

describe('the address of a home computer', () => {
  it('is a host that no DNS answers, and only its exact form is one', () => {
    expect(homeIdOf(homeUrlOf(ID))).toBe(ID);
    expect(homeIdOf(`${homeUrlOf(ID)}/v1/federation/message`)).toBe(ID);
    for (const url of ['http://hc-0123456789abcdef.home.invalid', 'https://hc-0123456789abcdef.home.invalid:8443', 'https://a@hc-0123456789abcdef.home.invalid', 'https://hc-0123456789abcdef.home.invalid.evil.example', 'https://aimeat.io', null]) {
      expect(homeIdOf(url)).toBeNull();
    }
  });

  it('is reached through the open connection, and fails as fetch does without one', async () => {
    await expect(homeFetch(homeUrlOf(ID))).rejects.toThrow('fetch failed');
    const off = setHomeTransport(ID, async r => new Response(`${r.method} ${r.path} ${Buffer.from(r.body).toString()}`));
    expect(await (await homeFetch(`${homeUrlOf(ID)}/v1/x?a=1`, { method: 'post', body: 'b' })).text()).toBe('POST /v1/x?a=1 b');
    // An older connection that closes late does not take the newer one away.
    const offNew = setHomeTransport(ID, async () => new Response('new'));
    off();
    expect(await (await homeFetch(homeUrlOf(ID))).text()).toBe('new');
    offNew();
  });

  it('is what the computer states as its own only to the node it joined', () => {
    const config = { nodeId: 'home', baseUrl: 'http://localhost:40050' };
    setOwnHomeLink('home', { host: homeHostOf(ID), joinedNodeId: 'online' });
    expect(federationBaseUrl(config, 'online')).toBe(homeUrlOf(ID));
    expect(federationBaseUrl(config, 'another')).toBe(config.baseUrl);
    setOwnHomeLink('home', null);
    expect(federationBaseUrl(config, 'online')).toBe(config.baseUrl);
  });
});

describe('the frames', () => {
  it('keep the body byte for byte', () => {
    const body = Buffer.from([0, 255, 10, 13, 128]);
    const f = decodeFrame(encodeFrame({ t: 'data', i: 7 }, body));
    expect(f?.header).toEqual({ t: 'data', i: 7 });
    expect(f?.body.equals(body)).toBe(true);
  });

  it('are refused when they are not frames', () => {
    const long = Buffer.alloc(10); long.writeUInt32BE(0xffffffff);
    for (const b of [Buffer.alloc(0), Buffer.from('abc'), long, Buffer.concat([Buffer.from([0, 0, 0, 2]), Buffer.from('[]')]), Buffer.concat([Buffer.from([0, 0, 0, 3]), Buffer.from('{x}')])]) {
      expect(decodeFrame(b)).toBeNull();
    }
    expect(pairsOf([['a', 1]])).toBeNull();
    expect(pairsOf(Array.from({ length: 201 }, () => ['a', 'b']))).toBeNull();
  });
});

describe('the joined node\'s end of the connection', () => {
  class Socket extends EventEmitter {
    readyState = 1;
    sent: Array<{ t: string; i?: number }> = [];
    closed: number[] = [];
    terminated = false;
    send(b: Buffer) { this.sent.push(decodeFrame(b)!.header as { t: string; i?: number }); }
    ping() { this.sent.push({ t: 'ping' }); }
    close(code: number) { this.closed.push(code); }
    terminate() { this.terminated = true; }
    say(header: Parameters<typeof encodeFrame>[0], body?: Uint8Array) { this.emit('message', encodeFrame(header, body), true); }
  }
  const open = () => {
    const ws = new Socket();
    const left = vi.fn(), closed = vi.fn();
    return { ws, left, closed, c: new HomeConnection(ws as unknown as WebSocket, { leave: left, close: closed }) };
  };
  const rq = (over = {}) => ({ method: 'GET', path: '/v1/download/a', headers: [] as Array<[string, string]>, body: new Uint8Array(0), ...over });
  afterEach(() => vi.useRealTimers());

  it('answers each request with its own answer, also when they come in another order', async () => {
    const { ws, c } = open();
    const a = c.send(rq()), b = c.send(rq());
    ws.say({ t: 'res', i: 2, s: 200, h: [] }); ws.say({ t: 'data', i: 2 }, Buffer.from('two')); ws.say({ t: 'end', i: 2 });
    ws.say({ t: 'res', i: 1, s: 404, h: [['x-a', 'b']] }); ws.say({ t: 'end', i: 1 });
    expect(await (await b).text()).toBe('two');
    expect([(await a).status, (await a).headers.get('x-a')]).toEqual([404, 'b']);
  });

  it('fails every request under way when the connection closes, an answer half read included', async () => {
    const { ws, c, closed } = open();
    const waiting = c.send(rq());
    const started = c.send(rq());
    ws.say({ t: 'res', i: 2, s: 200, h: [] });
    const body = (await started).text();
    ws.emit('close');
    await expect(waiting).rejects.toThrow('fetch failed');
    await expect(body).rejects.toThrow('fetch failed');
    await expect(c.send(rq())).rejects.toThrow('fetch failed');
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it('tells the computer when the caller gives up', async () => {
    const { ws, c } = open();
    const ctl = new AbortController();
    const p = c.send(rq({ signal: ctl.signal }));
    ctl.abort();
    await expect(p).rejects.toThrow(/abort/i);
    expect(ws.sent.at(-1)).toEqual({ t: 'cancel', i: 1 });
  });

  it('refuses a request over its size, and one over the number it carries at a time', async () => {
    const { c } = open();
    await expect(c.send(rq({ body: new Uint8Array(MAX_REQUEST_BYTES + 1) }))).rejects.toThrow('fetch failed');
    const under = Array.from({ length: MAX_IN_FLIGHT }, () => c.send(rq()).catch(() => 'ended'));
    await expect(c.send(rq())).rejects.toThrow('fetch failed');
    c.close(1000, 'bye');
    expect(await Promise.all(under)).toEqual(Array(MAX_IN_FLIGHT).fill('ended'));
  });

  it('ends an answer nobody reads, and an answer that is not one', async () => {
    const { ws, c } = open();
    const big = c.send(rq());
    ws.say({ t: 'res', i: 1, s: 200, h: [] });
    const r = await big;
    const mb = new Uint8Array(1024 * 1024);
    for (let n = 0; n <= MAX_UNREAD_BYTES / mb.length; n++) ws.say({ t: 'data', i: 1 }, mb);
    expect(ws.sent.at(-1)).toEqual({ t: 'cancel', i: 1 });
    await expect(r.arrayBuffer()).rejects.toThrow('fetch failed');
    const odd = c.send(rq());
    ws.say({ t: 'res', i: 2, s: 101, h: [] });
    await expect(odd).rejects.toThrow('fetch failed');
    const early = c.send(rq());
    ws.say({ t: 'data', i: 3 }, Buffer.from('x'));
    await expect(early).rejects.toThrow('fetch failed');
  });

  it('closes on bytes that are no frame, hears the computer leave, and ends a silent connection', () => {
    vi.useFakeTimers();
    const { ws, c, left } = open();
    ws.emit('message', Buffer.from('nonsense'), true);
    expect(ws.closed).toEqual([1002]);
    ws.say({ t: 'leave' });
    expect(left).toHaveBeenCalledTimes(1);
    c.beat();
    expect(ws.sent.at(-1)).toEqual({ t: 'ping' });
    c.beat(Date.now() + SILENT_MS + 1);
    expect(ws.terminated).toBe(true);
  });
});
