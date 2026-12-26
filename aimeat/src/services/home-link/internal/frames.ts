/**
 * @file src/services/home-link/internal/frames.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The binary frames of a home computer's connection: four bytes with the length of a
 *   JSON header, the header, then the body bytes unchanged. The bytes stay exact because the signatures
 *   of a federation request cover them (auth/pq-request.ts).
 * @structure HubFrame · HomeFrame · encodeFrame(header, body?) · decodeFrame(data)
 * @usage ws.send(encodeFrame({ t: 'data', i }, chunk)); const f = decodeFrame(buffer);
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (a home computer joins an AIMEAT on the internet).
 */

type Pairs = Array<[string, string]>;

/** What the joined node sends. */
export type HubFrame =
  /** First frame: the computer's id, the account it is joined to, and its name there. */
  | { t: 'hello'; id: string; account: string; name: string }
  | { t: 'req'; i: number; m: string; p: string; h: Pairs }
  | { t: 'cancel'; i: number };

/** What the home computer sends. */
export type HomeFrame =
  | { t: 'res'; i: number; s: number; h: Pairs }
  | { t: 'data'; i: number }
  | { t: 'end'; i: number }
  | { t: 'err'; i: number; e: string }
  /** The computer ends its membership. */
  | { t: 'leave' };

const MAX_HEADER_BYTES = 64 * 1024;

export function encodeFrame(header: HubFrame | HomeFrame, body?: Uint8Array): Buffer {
  const head = Buffer.from(JSON.stringify(header), 'utf8');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(head.length);
  return Buffer.concat(body ? [length, head, body] : [length, head]);
}

/** The header and body of a frame, or null when the bytes are not one. */
export function decodeFrame(data: Buffer): { header: { t: string; i?: unknown } & Record<string, unknown>; body: Buffer } | null {
  if (data.length < 6) return null;
  const length = data.readUInt32BE(0);
  if (length > MAX_HEADER_BYTES || data.length < 4 + length) return null;
  let header: unknown;
  // eslint-disable-next-line aimeat/no-silent-catch -- not JSON is a malformed frame: null is the answer
  try { header = JSON.parse(data.subarray(4, 4 + length).toString('utf8')); } catch { return null; }
  if (!header || typeof header !== 'object' || typeof (header as { t?: unknown }).t !== 'string') return null;
  return { header: header as { t: string } & Record<string, unknown>, body: data.subarray(4 + length) };
}

/** A frame's header pairs, or null when they are not a list of text pairs. */
export function pairsOf(v: unknown): Pairs | null {
  if (!Array.isArray(v) || v.length > 200) return null;
  return v.every(p => Array.isArray(p) && p.length === 2 && typeof p[0] === 'string' && typeof p[1] === 'string') ? v as Pairs : null;
}
