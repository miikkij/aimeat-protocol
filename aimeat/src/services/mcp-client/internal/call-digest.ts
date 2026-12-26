/**
 * @file src/services/mcp-client/internal/call-digest.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The digests a proxied call's usage row carries: one of the arguments as they were sent,
 *   one of the answer as it was read (invoke.ts callRemoteTool, setting mcp.remote_digests). Two rows
 *   can be compared, and a payload somebody holds can be checked against a row, without the node
 *   keeping the content.
 *
 *   KEYED, BECAUSE A SHORT ARGUMENT CAN BE GUESSED. A plain SHA-256 of `{"id":"4711"}` is found by
 *   hashing every id there could be, so a plain digest of a short value gives the value away to anyone
 *   who reads the row. The digest is HMAC-SHA-256 with a 32-byte key this node makes on first use and
 *   keeps in its own system record (`mcp.call-digest-key` of system@<node>, the way the pseudonym key
 *   is kept). Without the key a digest says nothing about the content; with it, the node's operator
 *   can recompute one. The key never leaves the node, and digests of two nodes cannot be compared.
 *
 *   WHAT IS DIGESTED. The value as canonical JSON: object keys sorted by UTF-16 code unit (the RFC 8785
 *   order, utils/memory-content.ts canonicalJson), no whitespace. So the digest does not depend on the
 *   order a caller wrote the keys in. For the answer the value is `{ content, structuredContent }`
 *   with `structuredContent` left out when the server sent none.
 *
 *   THE CEILING. At most DIGEST_MAX_CHARS characters of the canonical text are digested, and the
 *   serialisation stops there, so the cost of one digest has a ceiling whatever the payload's size.
 *   Measured 2026-12-05 on the development machine: 1 MB of text in one string 4 ms, 1 MB of small
 *   rows 23 ms; without the ceiling a 16 MB answer of small rows took 350 ms of the event loop. A
 *   digest cut at the ceiling says so (`cut: true`): it covers the first DIGEST_MAX_CHARS characters
 *   and nothing after them.
 * @structure DIGEST_MAX_CHARS · CallDigest · canonicalJsonUpTo() · callDigestKey() · digestOf()
 * @usage
 *   const key = await callDigestKey(storage, config.nodeId);
 *   const { digest, cut } = digestOf(key, effectiveArgs);   // 'hmac-sha256:<64 hex>'
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial (wish-mcp-yhdysk-yt-v-l-htev-n-sis-ll-n-tarkistus-ja-vain-luettelo).
 */
import { createHmac, randomBytes } from 'node:crypto';
import type { Storage } from '../../../storage/interface.js';
import { readSystem, updateSystem, UNCHANGED } from '../../classification/index.js';

/** The most canonical JSON text one digest covers, in characters (UTF-16 code units). */
export const DIGEST_MAX_CHARS = 1024 * 1024;

const KEY = 'mcp.call-digest-key';

export interface CallDigest {
  /** `hmac-sha256:` and 64 hex characters. */
  digest: string;
  /** True when the canonical text was longer than DIGEST_MAX_CHARS and the digest covers its start only. */
  cut: boolean;
}

/**
 * The canonical JSON of `value` (utils/memory-content.ts canonicalJson: sorted keys, what JSON cannot
 * hold dropped from an object and null in an array), stopped once `max` characters are written. The
 * same text as canonicalJson for a value that fits.
 */
export function canonicalJsonUpTo(value: unknown, max = DIGEST_MAX_CHARS): { text: string; cut: boolean } {
  const parts: string[] = [];
  let length = 0;
  const put = (s: string): void => { parts.push(s); length += s.length; };
  /** Writes one value; false when JSON has no form for it (undefined, a function, a symbol). */
  const write = (v: unknown): boolean => {
    if (length > max) return true;
    if (v === null || typeof v !== 'object') {
      const plain = JSON.stringify(v);
      if (plain === undefined) return false;
      put(plain);
      return true;
    }
    if (Array.isArray(v)) {
      put('[');
      let written = 0;
      // A copy of the list is walked, as the argument text walk does (classification/mcp-egress.ts):
      // check:field-reach cannot name an element read on a request value, and this reads them all.
      for (const item of [...v]) {
        if (length > max) break;
        if (written++) put(',');
        if (!write(item)) put('null');
      }
      put(']');
      return true;
    }
    const withJson = v as { toJSON?: () => unknown };
    if (typeof withJson.toJSON === 'function') return write(withJson.toJSON());
    // The members by key in UTF-16 code unit order, the order Array.prototype.sort gives strings.
    const members = Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    put('{');
    let first = true;
    for (const [k, member] of members) {
      if (length > max) break;
      const at = parts.length;
      const before = length;
      if (!first) put(',');
      put(`${JSON.stringify(k)}:`);
      if (write(member)) { first = false; continue; }
      // A member JSON cannot hold is dropped with its key.
      parts.length = at;
      length = before;
    }
    put('}');
    return true;
  };
  if (!write(value)) put('null');
  const text = parts.join('');
  return text.length > max ? { text: text.slice(0, max), cut: true } : { text, cut: false };
}

// process-local: nothing; every process reads the same stored key once and keeps it.
let cached: { nodeId: string; key: Buffer } | null = null;

/** The node's digest key, made on first use. It never leaves this node. */
export async function callDigestKey(storage: Storage, nodeId: string): Promise<Buffer> {
  if (cached?.nodeId === nodeId) return cached.key;
  const parse = (v: unknown) => (typeof v === 'object' && v && typeof (v as { key?: unknown }).key === 'string' ? (v as { key: string }) : null);
  const stored = parse((await readSystem(storage, nodeId, KEY))?.value);
  const hex = stored?.key ?? (await updateSystem(storage, nodeId, KEY, parse,
    cur => (cur ? UNCHANGED : { key: randomBytes(32).toString('hex') }), null, 'mcp-gateway'))!.key;
  cached = { nodeId, key: Buffer.from(hex, 'hex') };
  return cached.key;
}

/** The keyed digest of one value: HMAC-SHA-256 over at most DIGEST_MAX_CHARS characters of its canonical JSON. */
export function digestOf(key: Buffer, value: unknown): CallDigest {
  const { text, cut } = canonicalJsonUpTo(value);
  return { digest: `hmac-sha256:${createHmac('sha256', key).update(text, 'utf8').digest('hex')}`, cut };
}
