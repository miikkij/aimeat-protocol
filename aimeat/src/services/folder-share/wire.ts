/**
 * @file src/services/folder-share/wire.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The signed requests about shared folders between a home computer and the AIMEAT it joined:
 *   how the joined one asks, how the computer answers, and who may ask what of whom.
 *
 *   A HOME COMPUTER ANSWERS ONE ASKER, the AIMEAT it joined, by the key it pinned when it joined. The
 *   joined AIMEAT takes the word that the folders changed from a joined home computer only. Both
 *   signatures cover the address with its query, so an answer for one file cannot be asked with the
 *   request of another.
 * @structure askComputer · askComputerJson · folderRequestRefusal · answerFolderAsk
 * @usage const list = await askComputerJson(deps, peer, FOLDERS_PATH, FolderListSchema);
 * @version-history
 *   v1.0.1 — 2026-12-26 — `length` in the address of a piece: no more than that is sent (security review, portion 80).
 *   v1.0.0 — 2026-12-24 — Initial (a folder shared from the person's own computer).
 */
import type { z } from 'zod';
import { pqRequestHeaders } from '../../auth/pq-request.js';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { homeFetch } from '../../utils/home-route.js';
import { readBodyCapped } from '../../utils/read-capped.js';
import type { PeerInfo } from '../federation.js';
import { isHomePeer } from '../federation-record/tiers.js';
import { readLink } from '../home-link-record/link-store.js';
import { checkNodeRequest, signNodeRequest } from '../signed-node-request.js';
import { askFields, FILE_ID_RE, FOLDER_ID_RE, FOLDER_LIMITS, FOLDERS_PATH } from './contract.js';
import { cardsFor, pageFor, pieceFor, type FolderDeps } from './home.js';

type Refusal = { ok: false; status: number; code: string; message: string };
const refuse = (status: number, code: string, message: string): Refusal => ({ ok: false, status, code, message });

const ASK_MS = 60_000;
/** A page of the longest paths the contract allows. */
const JSON_MAX = 12 * 1024 * 1024;

/** Ask a joined home computer. The answer is its bytes, or its refusal; NOT_CONNECTED when it is away. */
export async function askComputer(
  deps: { config: AimeatConfig; storage: Storage }, peer: { nodeId: string; url: string }, pathWithQuery: string, maxBytes: number = FOLDER_LIMITS.piece, signal?: AbortSignal,
): Promise<{ ok: true; data: Buffer } | Refusal> {
  const url = `${peer.url}${pathWithQuery}`;
  const signed = await signNodeRequest(deps.storage, deps.config, peer.nodeId, askFields(pathWithQuery));
  try {
    const limit = AbortSignal.timeout(ASK_MS);
    const res = await homeFetch(url, { headers: { ...signed, ...pqRequestHeaders(url, { method: 'GET', headers: signed }) }, signal: signal ? AbortSignal.any([signal, limit]) : limit });
    const body = await readBodyCapped(res, Math.max(maxBytes, 64 * 1024));
    if (!body) return refuse(502, 'ANSWER_TOO_LARGE', 'The computer answered with more than was asked.');
    if (res.status === 200) return { ok: true, data: body };
    const said = parsed(body) as { error?: { code?: unknown; message?: unknown } } | null;
    const code = said?.error?.code;
    return refuse(res.status, typeof code === 'string' && /^[A-Z_]{3,60}$/.test(code) ? code : 'COMPUTER_REFUSED', typeof said?.error?.message === 'string' ? said.error.message.slice(0, 300) : 'The computer did not give the answer.');
  } catch (err) {
    const name = (err as { name?: string })?.name;
    return name === 'TimeoutError' ? refuse(504, 'COMPUTER_SLOW', 'The computer did not answer in time.') : refuse(503, 'NOT_CONNECTED', 'The computer that shares this is not connected now.');
  }
}

function parsed(body: Buffer): unknown {
  // eslint-disable-next-line aimeat/no-silent-catch -- not JSON is an answer that says nothing: null
  try { return JSON.parse(body.toString('utf8')); } catch { return null; }
}

/** The same for an answer in JSON, read by its schema: a home computer runs whatever its person installed. */
export async function askComputerJson<S extends z.ZodTypeAny>(
  deps: { config: AimeatConfig; storage: Storage }, peer: { nodeId: string; url: string }, pathWithQuery: string, schema: S,
): Promise<{ ok: true; data: z.infer<S> } | Refusal> {
  const out = await askComputer(deps, peer, pathWithQuery, JSON_MAX);
  if (!out.ok) return out;
  const read = schema.safeParse((parsed(out.data) as { data?: unknown } | null)?.data);
  return read.success ? { ok: true, data: read.data as z.infer<S> } : refuse(502, 'ANSWER_INVALID', 'The computer\'s answer is not a list of shared files.');
}

/**
 * Who asks, or the refusal. `from` says which end this is: a home computer hears the AIMEAT it joined,
 * and that AIMEAT hears its joined home computers.
 */
export async function folderRequestRefusal(
  deps: { config: AimeatConfig; storage: Storage; peers: ReadonlyMap<string, PeerInfo> | undefined },
  headers: Record<string, string | string[] | undefined>, pathWithQuery: string, from: 'joined' | 'home',
): Promise<{ ok: true; peer: PeerInfo } | Refusal> {
  let peer: PeerInfo | undefined;
  const link = from === 'joined' ? await readLink(deps) : null;
  const checked = await checkNodeRequest(headers, {
    thisNodeId: deps.config.nodeId, fields: askFields(pathWithQuery),
    keyOf: (source) => {
      const p = deps.peers?.get(source);
      const known = from === 'joined' ? link?.state === 'joined' && link.node_id === source : !!p && isHomePeer(p) && p.status === 'active';
      if (!p || !known) return refuse(403, 'NOT_YOUR_ASKER', from === 'joined' ? 'This computer answers only the AIMEAT it joined.' : 'Only a home computer that joined this AIMEAT, and is connected to it, says this.');
      peer = p;
      return { publicKey: p.publicKey, pqPublicKey: p.pqPublicKey ?? null, pqPinnedAt: p.pqPinnedAt ?? null };
    },
    missingMessage: 'The request is signed with the asker\'s node key (x-source-node, x-timestamp, x-audience, x-nonce, x-signature).',
    badSignatureMessage: 'The request is not signed with the key pinned here for that asker.',
  });
  if (!checked.ok) return checked;
  return peer ? { ok: true, peer } : refuse(403, 'NOT_YOUR_ASKER', 'This computer answers only the AIMEAT it joined.');
}

export type FolderAnswer = { ok: true; json: Record<string, unknown> } | { ok: true; bytes: Buffer } | Refusal;

const whole = (v: string | null): number | null => (v !== null && /^\d{1,16}$/.test(v) ? Number(v) : null);

/** What this home computer answers to one checked request: the folders, one page of a list, or one piece of a file. */
export async function answerFolderAsk(deps: FolderDeps, pathWithQuery: string): Promise<FolderAnswer> {
  const at = new URL(pathWithQuery, 'http://home.invalid');
  const [folder, files, file, ...more] = at.pathname.slice(FOLDERS_PATH.length).split('/').slice(1);
  if (!folder) return { ok: true, json: { folders: await cardsFor(deps) } };
  const no = refuse(404, 'NOT_SHARED', 'This computer shares no such folder or file now.');
  if (!FOLDER_ID_RE.test(folder) || files !== 'files' || more.length) return no;
  const from = whole(at.searchParams.get('from') ?? '0');
  if (from === null) return refuse(400, 'INVALID_INPUT', 'from is a whole number.');
  if (file === undefined) {
    const page = await pageFor(deps, folder, from, at.searchParams.get('version') ?? '');
    return page.ok ? { ok: true, json: page.data } : page;
  }
  const size = whole(at.searchParams.get('size'));
  const modified = whole(at.searchParams.get('modified'));
  if (!FILE_ID_RE.test(file)) return no;
  if (size === null || modified === null) return refuse(400, 'INVALID_INPUT', 'size and modified name the state of the file.');
  // Left out by an AIMEAT from before it, which takes a whole piece.
  const length = whole(at.searchParams.get('length') ?? String(FOLDER_LIMITS.piece));
  if (length === null) return refuse(400, 'INVALID_INPUT', 'length is a whole number of bytes.');
  const piece = await pieceFor(deps, folder, file, { from, size, modified, length });
  return piece.ok ? { ok: true, bytes: piece.data } : piece;
}
