/**
 * @file src/services/home-link/internal/connection.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The joined node's end of one home computer's open connection: it sends a request as a
 *   frame and answers a Response whose body arrives in pieces. A request ends with an error, as a
 *   fetch does, when the connection closes, the caller's signal aborts, or the computer answers
 *   something that is not an answer. An answer nobody reads is ended at MAX_UNREAD_BYTES, and requests the
 *   computer does not read are refused past MAX_WAITING_BYTES.
 * @structure HomeConnection(ws, opts) · send(request) · close(code, reason) · onLeave / onClose
 * @usage const c = new HomeConnection(ws, { onLeave, onClose }); setHomeTransport(id, r => c.send(r));
 * @version-history
 *   v1.1.0 — 2026-12-26 — The reason of a failed request is read only when it is a text; the exception
 *     left the message listener and ended the process (security review portion 62, F-c91fd7b017).
 *   2026-12-26 — Requests that wait for a computer have a limit in bytes (security review, portion 80).
 *   v1.0.0 — 2026-12-24 — Initial (a home computer joins an AIMEAT on the internet).
 */
import type { WebSocket } from 'ws';
import type { HomeRequest } from '../../../utils/home-route.js';
import { MAX_IN_FLIGHT, MAX_REQUEST_BYTES, MAX_UNREAD_BYTES, MAX_WAITING_BYTES, SILENT_MS, requestHeaders } from '../../home-link-record/contract.js';
import { decodeFrame, encodeFrame, pairsOf } from './frames.js';

interface Pending {
  /** Settles the request with its Response, or rejects it before one started. */
  resolve: (r: Response) => void;
  reject: (e: Error) => void;
  /** The body of a started answer. */
  body: ReadableStreamDefaultController<Uint8Array> | null;
  release: () => void;
}

const failed = (why: string): TypeError => new TypeError('fetch failed', { cause: new Error(why) });
/** An answer of these statuses has no body, and Response refuses one. */
const NO_BODY = new Set([204, 205, 304]);

export class HomeConnection {
  private readonly pending = new Map<number, Pending>();
  private next = 1;
  private closed = false;
  private lastHeard = Date.now();
  /** A request was refused because too much waits for the computer. */
  private full = false;
  /** The bytes written to the connection, and those of them the computer had taken at the last round. */
  private written = 0;
  private takenBefore: number | null = null;

  constructor(private readonly ws: WebSocket, private readonly on: { leave: () => void; close: () => void }) {
    ws.on('message', (data: Buffer, isBinary: boolean) => { if (isBinary) this.receive(Buffer.isBuffer(data) ? data : Buffer.from(data)); });
    ws.on('pong', () => { this.lastHeard = Date.now(); });
    // An error is followed by a close, where everything ends.
    ws.on('error', () => undefined);
    ws.once('close', () => this.end());
  }

  /**
   * Ping the computer, and end the connection when it has been silent too long, or when requests were
   * refused for the ones that wait and it has taken none of those since the previous round. What waits
   * is no answer to that: new requests take the room of the ones it read.
   */
  beat(now = Date.now()): void {
    if (now - this.lastHeard > SILENT_MS) { this.ws.terminate(); return; }
    const waiting = this.ws.bufferedAmount;
    const taken = this.written - waiting;
    if (this.full && this.takenBefore !== null && taken <= this.takenBefore) { this.ws.terminate(); return; }
    this.takenBefore = this.full ? taken : null;
    if (waiting < MAX_WAITING_BYTES / 2) this.full = false;
    if (this.ws.readyState === 1) this.ws.ping();
  }

  close(code: number, reason: string): void {
    this.ws.close(code, reason);
    // A computer that lost its network never answers the close frame.
    setTimeout(() => this.ws.terminate(), 2_000).unref();
    this.end();
  }

  send(rq: HomeRequest): Promise<Response> {
    if (this.closed || this.ws.readyState !== 1) return Promise.reject(failed('The home computer is not connected.'));
    if (this.pending.size >= MAX_IN_FLIGHT) return Promise.reject(failed('The home computer has too many requests under way.'));
    const size = rq.body.byteLength;
    if (size > MAX_REQUEST_BYTES) return Promise.reject(failed('The request is larger than a home computer takes.'));
    if (this.ws.bufferedAmount > 0 && this.ws.bufferedAmount + size > MAX_WAITING_BYTES) {
      this.full = true;
      return Promise.reject(failed('The home computer has not read the requests sent to it. Try again later.'));
    }
    const i = this.next++;
    return new Promise<Response>((resolve, reject) => {
      const signal = rq.signal ?? null;
      const abort = (): void => {
        const p = this.pending.get(i);
        const why = signal?.reason instanceof Error ? signal.reason : new DOMException('This operation was aborted', 'AbortError');
        this.settle(i);
        this.write(encodeFrame({ t: 'cancel', i }));
        if (p?.body) p.body.error(why); else reject(why);
      };
      this.pending.set(i, { resolve, reject, body: null, release: () => signal?.removeEventListener('abort', abort) });
      signal?.addEventListener('abort', abort, { once: true });
      this.write(encodeFrame({ t: 'req', i, m: rq.method, p: rq.path, h: requestHeaders(rq.headers) }, rq.body));
    });
  }

  private write(frame: Buffer): void {
    if (this.ws.readyState !== 1) return;
    this.written += frame.byteLength;
    this.ws.send(frame, { binary: true });
  }

  /** The request is over: its number is free and the caller's signal is let go. */
  private settle(i: number): Pending | undefined {
    const p = this.pending.get(i);
    if (p) { this.pending.delete(i); p.release(); }
    return p;
  }

  private fail(i: number, why: string): void {
    const p = this.settle(i);
    if (p?.body) p.body.error(failed(why)); else p?.reject(failed(why));
  }

  private receive(data: Buffer): void {
    this.lastHeard = Date.now();
    const frame = decodeFrame(data);
    if (!frame) { this.ws.close(1002, 'bad frame'); return; }
    if (frame.header.t === 'leave') { this.on.leave(); return; }
    const i = frame.header.i;
    // An answer to a request that was cancelled is still on its way; it is dropped.
    if (typeof i !== 'number' || !this.pending.has(i)) return;
    switch (frame.header.t) {
      case 'res': this.start(i, frame.header.s, frame.header.h); return;
      case 'data': this.piece(i, frame.body); return;
      case 'end': {
        const p = this.settle(i);
        if (p?.body) p.body.close(); else p?.reject(failed('The home computer ended the request without an answer.'));
        return;
      }
      // The text is the computer's own JSON: an object there has no text form, and String() throws on it.
      case 'err': this.fail(i, `The home computer could not answer: ${typeof frame.header.e === 'string' ? frame.header.e.slice(0, 200) : 'no reason given'}`); return;
      default: this.ws.close(1002, 'bad frame');
    }
  }

  private start(i: number, status: unknown, headers: unknown): void {
    const p = this.pending.get(i);
    const pairs = pairsOf(headers);
    if (!p || p.body || typeof status !== 'number' || !Number.isInteger(status) || status < 200 || status > 599 || !pairs) {
      this.fail(i, 'The home computer sent an answer that cannot be read.');
      return;
    }
    const body = new ReadableStream<Uint8Array>({
      start: (controller) => { p.body = controller; },
      // The reader stopped: the rest is of no use.
      cancel: () => { if (this.settle(i)) this.write(encodeFrame({ t: 'cancel', i })); },
    }, new ByteLengthQueuingStrategy({ highWaterMark: MAX_UNREAD_BYTES }));
    try {
      p.resolve(new Response(NO_BODY.has(status) ? null : body, { status, headers: pairs }));
    } catch (err) {
      p.body = null;
      this.fail(i, `The home computer sent an answer that cannot be read: ${String(err).slice(0, 120)}`);
    }
  }

  private piece(i: number, bytes: Buffer): void {
    const p = this.pending.get(i);
    if (!p?.body) { this.fail(i, 'The home computer sent a body before its answer.'); return; }
    if ((p.body.desiredSize ?? 0) < bytes.byteLength) {
      this.write(encodeFrame({ t: 'cancel', i }));
      this.fail(i, 'The answer was larger than this node keeps unread.');
      return;
    }
    if (bytes.byteLength) p.body.enqueue(new Uint8Array(bytes));
  }

  private end(): void {
    if (this.closed) return;
    this.closed = true;
    for (const i of [...this.pending.keys()]) this.fail(i, 'The home computer\'s connection closed.');
    this.on.close();
  }
}
