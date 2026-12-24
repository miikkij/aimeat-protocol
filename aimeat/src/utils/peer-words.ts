/**
 * @file src/utils/peer-words.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Another node's text, before it goes into an answer, a log line or a stored error of this
 *   node: cut to a length, on one line, and marked as that node's words.
 *
 *   WHY. A peer's answer may be megabytes, and it was written by another node's operator or by whoever
 *   took that node over. Uncut it filled logs and answers, and unmarked it read as if this node had said
 *   it, also to an AI that holds the operator's tools (security review portion 46, F-5d02944ce1,
 *   F-9107d2a673, F-2e3f517607, F-739e13966b).
 * @structure peerWords(value, max) · peerCode(value) · isPeerId(value) ·peerSays(nodeId, value, max) · peerBody(body, max) · peerError(body, text)
 * @usage
 *   message: `${peerSays(nodeId, answer.error?.message)}`          // aimeat-b-001 says: "Not now."
 *   const { code, message } = peerError(answer.json, answer.text);
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 46).
 */

/** The most of another node's sentence this node repeats. */
export const PEER_WORDS_MAX = 300;
/** The most of another node's code or id this node repeats. */
export const PEER_CODE_MAX = 60;

/** Another node's text on one line, at most `max` characters; '' for anything that is not text. */
export function peerWords(value: unknown, max = PEER_WORDS_MAX): string {
  if (typeof value !== 'string') return '';
  // Only the start is looked at: the rest of a very long text is never read.
  // eslint-disable-next-line no-control-regex -- control characters are what is taken away
  const line = value.slice(0, max * 4).replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').replace(/ {2,}/g, ' ').trim();
  return line.length > max || value.length > max * 4 ? `${line.slice(0, max)}…` : line;
}

/** Another node's error code or id: short, and only the characters a code or an id has. */
export function peerCode(value: unknown, max = PEER_CODE_MAX): string {
  return typeof value === 'string' ? value.slice(0, max).replace(/[^A-Za-z0-9_.:-]/g, '') : '';
}

/** Whether another node's id (a node id, a request id) is one this node keeps: up to 200 characters, no space or markup. */
export function isPeerId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 200 && /^[A-Za-z0-9_.:@#/-]+$/.test(value);
}

/** A sentence that names whose words these are; '' when that node said nothing. */
export function peerSays(nodeId: string, value: unknown, max = PEER_WORDS_MAX): string {
  const words = peerWords(value, max);
  return words ? `${nodeId} says: "${words}"` : '';
}

/** Another node's JSON answer for this node's own answer: as it is while it is small, else its start as text. */
export function peerBody(body: unknown, max = 4000): unknown {
  if (body === undefined || body === null) return null;
  const text = JSON.stringify(body);
  return text.length <= max ? body : { cut: true, text: peerWords(text) };
}

/** The code and the message of another node's refusal, in the shapes AIMEAT nodes answer with, else its raw text. */
export function peerError(body: unknown, text?: unknown): { code: string; message: string } {
  const e = (body && typeof body === 'object' ? (body as { error?: unknown }).error : undefined);
  if (e && typeof e === 'object') {
    const { code, message } = e as { code?: unknown; message?: unknown };
    return { code: peerCode(code), message: peerWords(message) };
  }
  return { code: '', message: peerWords(typeof e === 'string' ? e : text) };
}
