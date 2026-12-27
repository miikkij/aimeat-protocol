/**
 * @file src/services/home-link/internal/client.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The home computer's end of its connection: it opens one WebSocket to the node it joined,
 *   signed with its node key, and answers the requests that arrive through it.
 *
 *   A REQUEST IS CHECKED HERE FIRST. homeAnswers() names what a home computer answers; everything else
 *   is 404 and never reaches a route. What passes goes through this node's own HTTP server in process
 *   (services/request/injector.ts), from an address that is not loopback and with no sign-in, so every
 *   route makes the checks it makes for a request from the internet, the peer's signature first.
 * @structure HOME_REQUEST_ADDRESS · openHomeConnection(deps, target, on) · HomeConnectionEnd · OpenConnection
 * @usage const c = await openHomeConnection(deps, { url, nodeId }, { hello }); const end = await c.ended;
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (a home computer joins an AIMEAT on the internet).
 */
import type { ClientRequestArgs } from 'node:http';
import WebSocket from 'ws';
import type { AimeatConfig } from '../../../config.js';
import { pqRequestHeaders } from '../../../auth/pq-request.js';
import type { Storage } from '../../../storage/interface.js';
import { runAsNode } from '../../../utils/gaii.js';
import { homeHostOf, HOME_ID_RE } from '../../../utils/home-route.js';
import { logger } from '../../../utils/logger.js';
import { guardedLookup } from '../../../utils/outbound-connect-guard.js';
import { withInProcessFetch } from '../../request/injector.js';
import { signNodeRequest } from '../../signed-node-request.js';
import {
  CHUNK_BYTES, HOME_SOCKET_PATH, HOME_SOCKET_PURPOSE, homeAnswers, MAX_IN_FLIGHT, MAX_REQUEST_BYTES, PING_MS, requestHeaders, SILENT_MS,
} from '../../home-link-record/contract.js';
import { decodeFrame, encodeFrame, pairsOf, type HomeFrame } from './frames.js';

/** The address the app sees such a request come from: of the benchmark range, so it is nobody's and not loopback. */
export const HOME_REQUEST_ADDRESS = '198.18.0.1';
/** How long the upgrade and then the first frame may take. */
const OPEN_TIMEOUT_MS = 15_000;
/** The answer's headers that describe the in-process hop and not the answer. */
const HOP_HEADERS = new Set(['connection', 'keep-alive', 'transfer-encoding', 'content-encoding', 'content-length', 'date', 'set-cookie']);

export interface Hello { id: string; account: string; name: string }

export type HomeConnectionEnd =
  /** The node refused the connection, with its reason. */
  | { how: 'refused'; status: number; code: string }
  /** Nothing usable answered. */
  | { how: 'unreachable'; why: string }
  /** An open connection closed, with the WebSocket's close code. */
  | { how: 'closed'; code: number };

export interface OpenConnection {
  /** Resolves when the connection is over, however it ended. Never rejects. */
  ended: Promise<HomeConnectionEnd>;
  /** Tell the node that this computer leaves. False when the connection is not open. */
  leave(): boolean;
  close(): void;
}

interface Deps { config: AimeatConfig; storage: Storage }

/** Open one connection to the node `target`. `hello` runs once, before the first request is answered. */
export async function openHomeConnection(
  deps: Deps, target: { url: string; nodeId: string }, on: { hello: (h: Hello) => Promise<void> },
): Promise<OpenConnection> {
  const url = `${target.url}${HOME_SOCKET_PATH}`;
  const headers = {
    ...await signNodeRequest(deps.storage, deps.config, target.nodeId, { purpose: HOME_SOCKET_PURPOSE }),
  };
  const ws = new WebSocket(url.replace(/^http/, 'ws'), {
    headers: { ...headers, ...pqRequestHeaders(url, { method: 'GET', headers }) },
    perMessageDeflate: false, followRedirects: false, handshakeTimeout: OPEN_TIMEOUT_MS, maxPayload: MAX_REQUEST_BYTES + 128 * 1024,
    // The name answers no private address when the connection opens, as for every request to a node.
    lookup: guardedLookup as ClientRequestArgs['lookup'],
  });
  return serve(deps, ws, on);
}

function serve(deps: Deps, ws: WebSocket, on: { hello: (h: Hello) => Promise<void> }): OpenConnection {
  const running = new Map<number, AbortController>();
  let origin: string | null = null;
  let ready: Promise<void> = Promise.resolve();
  let lastHeard = Date.now();
  const heard = (): void => { lastHeard = Date.now(); };

  const send = (frame: HomeFrame, body?: Uint8Array): Promise<void> => new Promise((resolve, reject) => {
    if (ws.readyState !== WebSocket.OPEN) { reject(new Error('The connection is closed.')); return; }
    ws.send(encodeFrame(frame, body), { binary: true }, err => { if (err) reject(err); else resolve(); });
  });

  const answer = async (i: number, m: string, p: string, h: Array<[string, string]>, body: Buffer): Promise<void> => {
    const ctl = new AbortController();
    running.set(i, ctl);
    try {
      await ready;
      if (!origin || !homeAnswers(m, p, h)) {
        await send({ t: 'res', i, s: 404, h: [['content-type', 'application/json']] });
        await send({ t: 'data', i }, Buffer.from(JSON.stringify({ ok: false, error: { code: 'NOT_FOUND', message: 'A home computer does not answer this request.' } })));
        await send({ t: 'end', i });
        return;
      }
      await withInProcessFetch(deps.config, { from: { origin, address: HOME_REQUEST_ADDRESS } }, async (fetchIn) => {
        const res = await fetchIn(p, {
          method: m, headers: [...requestHeaders(h), ['accept-encoding', 'identity']], redirect: 'manual', signal: ctl.signal,
          ...(m === 'GET' || m === 'HEAD' ? {} : { body: new Uint8Array(body) }),
        });
        await send({ t: 'res', i, s: res.status, h: [...res.headers.entries()].filter(([k]) => !HOP_HEADERS.has(k)) });
        for await (const chunk of res.body ?? []) {
          for (let at = 0; at < chunk.length; at += CHUNK_BYTES) await send({ t: 'data', i }, chunk.subarray(at, at + CHUNK_BYTES));
        }
        await send({ t: 'end', i });
      });
    } catch (err) {
      if (ctl.signal.aborted || ws.readyState !== WebSocket.OPEN) return;
      logger.warn('home-link: a request could not be answered', { method: m, path: p.split('?', 1)[0], error: String(err) });
      await send({ t: 'err', i, e: 'The computer could not answer the request.' });
    } finally {
      running.delete(i);
    }
  };

  const receive = (data: Buffer): void => {
    const frame = decodeFrame(data);
    const f = frame?.header;
    if (!frame || !f) { ws.close(1002, 'bad frame'); return; }
    if (f.t === 'hello') {
      if (origin || typeof f.id !== 'string' || !HOME_ID_RE.test(f.id) || typeof f.account !== 'string' || typeof f.name !== 'string') { ws.close(1002, 'bad frame'); return; }
      // The Host header of every request here: the host the node signed its requests for.
      origin = `http://${homeHostOf(f.id)}`;
      ready = on.hello({ id: f.id, account: f.account, name: f.name });
      ready.catch((err: unknown) => {
        logger.warn('home-link: the connection could not be used', { error: String(err) });
        ws.close(1011, 'error');
      });
      return;
    }
    if (typeof f.i !== 'number') { ws.close(1002, 'bad frame'); return; }
    if (f.t === 'cancel') { running.get(f.i)?.abort(); return; }
    const h = pairsOf(f.h);
    if (f.t !== 'req' || typeof f.m !== 'string' || typeof f.p !== 'string' || !h || running.has(f.i) || running.size >= MAX_IN_FLIGHT) { ws.close(1002, 'bad frame'); return; }
    answer(f.i, f.m.toUpperCase(), f.p, h, frame.body).catch((err: unknown) => { logger.debug('home-link: an answer was not sent', { error: String(err) }); });
  };

  const ended = new Promise<HomeConnectionEnd>((resolve) => {
    let failure: HomeConnectionEnd | null = null;
    let opened = false;
    // process-local: watches the one connection this process opened, and stops with it.
    const watch = setInterval(() => { if (Date.now() - lastHeard > (origin ? SILENT_MS : OPEN_TIMEOUT_MS * 2)) ws.terminate(); }, PING_MS / 2);
    watch.unref();
    ws.on('open', () => { opened = true; heard(); });
    ws.on('ping', heard);
    ws.on('message', (data: Buffer, isBinary: boolean) => {
      heard();
      if (isBinary) runAsNode(deps.config.nodeId, () => receive(Buffer.isBuffer(data) ? data : Buffer.from(data)));
    });
    ws.on('unexpected-response', (_req, res) => {
      const code = res.headers['x-aimeat-error'];
      failure = { how: 'refused', status: res.statusCode ?? 0, code: typeof code === 'string' ? code.slice(0, 80) : '' };
      res.resume();
      ws.terminate();
    });
    ws.on('error', (err) => { failure ??= { how: 'unreachable', why: err.message.slice(0, 200) }; });
    ws.on('close', (code) => {
      clearInterval(watch);
      for (const ctl of running.values()) ctl.abort();
      resolve(!opened && failure ? failure : { how: 'closed', code });
    });
  });

  return {
    ended,
    leave: () => {
      if (ws.readyState !== WebSocket.OPEN || !origin) return false;
      send({ t: 'leave' }).catch((err: unknown) => { logger.debug('home-link: the leave was not sent', { error: String(err) }); });
      return true;
    },
    close: () => {
      if (ws.readyState === WebSocket.CONNECTING) { ws.terminate(); return; }
      ws.close(1000, 'bye');
      setTimeout(() => ws.terminate(), 2_000).unref();
    },
  };
}
