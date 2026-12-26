/**
 * @file test/helpers/fake-object-stores.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An S3 bucket and an Azure container on the fetch the store clients send through, for
 *   the tests of a file that moves in pieces: whole writes, multipart uploads (S3), blocks (Azure),
 *   ranged reads with If-Match, HEAD, DELETE and the list of unfinished multipart uploads. Nothing
 *   listens on a port, so files of tens of megabytes are cheap. An Azure request is refused unless its
 *   Shared Key signature is the one of the request as it arrived; the S3 signatures are checked by
 *   test/helpers/fake-s3.ts, over HTTP.
 *
 *   WHAT IT MEASURES. `meter` is shared by the stores of one test: the largest request and answer, and
 *   `held`, the most bytes the node had read from a store and not yet written to one.
 * @structure Meter · FakeObjectStore · fakeObjectStore
 * @usage const s3 = fakeObjectStore('s3', meter); s3.objects.set('p/a', { body, type }); s3.store;
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (a file moves between stores in pieces).
 */
import { createHash } from 'node:crypto';
import { createS3Store } from '../../src/storage/blob/s3-client.js';
import { azureSharedKey, createAzureStore } from '../../src/storage/blob/azure-client.js';
import type { BlobStore } from '../../src/storage/blob/blob-types.js';

export class Meter {
  largestAnswer = 0;
  largestRequest = 0;
  held = 0;
  private now = 0;
  read(n: number): void { this.largestAnswer = Math.max(this.largestAnswer, n); this.now += n; this.held = Math.max(this.held, this.now); }
  wrote(n: number): void { this.largestRequest = Math.max(this.largestRequest, n); this.now = Math.max(0, this.now - n); }
  /** Start measuring here. */
  reset(): void { this.largestAnswer = this.largestRequest = this.held = this.now = 0; }
}

export interface SeenRequest { method: string; key: string; query: URLSearchParams; headers: Record<string, string>; body: Buffer }

interface Unfinished { key: string; type: string; startedAt: string; parts: Map<string, Buffer> }

export interface FakeObjectStore {
  store: BlobStore;
  objects: Map<string, { body: Buffer; type: string }>;
  /** Multipart uploads that were begun and are neither complete nor aborted (S3), or the keys that
   *  hold blocks no list committed (Azure). */
  unfinished: Map<string, Unfinished>;
  requests: string[];
  /** Runs before a request is answered; an answer it gives is the store's answer. */
  before: ((r: SeenRequest) => Response | void | Promise<Response | void>) | null;
}

const ACCOUNT_KEY = 'ZmFrZS1rZXk=';
const etagOf = (b: Buffer) => `"${createHash('md5').update(b).digest('hex')}"`;
const answer = (body: string | Buffer | null, status: number, headers: Record<string, string> = {}) =>
  new Response(body === null ? null : new Uint8Array(Buffer.from(body as Buffer)), { status, headers });
export const refusal = (status: number, code: string) => answer(`<Error><Code>${code}</Code><Message>No.</Message></Error>`, status);

export function fakeObjectStore(kind: 's3' | 'azure', meter = new Meter()): FakeObjectStore {
  const objects: FakeObjectStore['objects'] = new Map();
  const unfinished: FakeObjectStore['unfinished'] = new Map();
  let ids = 0;

  function readObject(r: SeenRequest): Response {
    const o = objects.get(r.key);
    if (!o) return r.method === 'HEAD' ? answer(null, 404) : refusal(404, 'NoSuchKey');
    const head = { 'content-type': o.type, etag: etagOf(o.body) };
    if (r.headers['if-match'] && r.headers['if-match'] !== head.etag) return refusal(412, 'PreconditionFailed');
    if (r.method === 'HEAD') return answer(null, 200, { ...head, 'content-length': String(o.body.length) });
    const m = /^bytes=(\d+)-(\d+)$/.exec(r.headers.range ?? r.headers['x-ms-range'] ?? '');
    if (m && Number(m[1]) >= o.body.length) return refusal(416, 'InvalidRange');
    const body = m ? o.body.subarray(Number(m[1]), Number(m[2]) + 1) : o.body;
    meter.read(body.length);
    return answer(body, m ? 206 : 200, head);
  }

  function s3Answer(r: SeenRequest): Response {
    const id = r.query.get('uploadId') ?? '';
    if (r.method === 'POST' && r.query.has('uploads')) {
      const made = `up-${++ids}&<`;
      unfinished.set(made, { key: r.key, type: r.headers['content-type'] ?? '', startedAt: new Date().toISOString(), parts: new Map() });
      return answer(`<InitiateMultipartUploadResult><UploadId>${made.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</UploadId></InitiateMultipartUploadResult>`, 200);
    }
    if (r.method === 'GET' && r.query.has('uploads')) {
      const all = [...unfinished].filter(([, u]) => u.key.startsWith(r.query.get('prefix') ?? ''));
      return answer(`<ListMultipartUploadsResult><IsTruncated>false</IsTruncated>${all.map(([k, u]) =>
        `<Upload><Key>${u.key}</Key><UploadId>${k.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</UploadId><Initiated>${u.startedAt}</Initiated></Upload>`).join('')}</ListMultipartUploadsResult>`, 200);
    }
    if (id) {
      const up = unfinished.get(id);
      if (!up || up.key !== r.key) return refusal(404, 'NoSuchUpload');
      if (r.method === 'DELETE') { unfinished.delete(id); return answer(null, 204); }
      if (r.method === 'PUT') {
        up.parts.set(r.query.get('partNumber')!, Buffer.from(r.body));
        return answer(null, 200, { etag: etagOf(r.body) });
      }
      const listed = [...r.body.toString().matchAll(/<PartNumber>(\d+)<\/PartNumber><ETag>(.*?)<\/ETag>/g)];
      const parts = listed.map(m => ({ data: up.parts.get(m[1]!), etag: m[2]!.replace(/&quot;/g, '"') }));
      if (!parts.length || parts.some(p => !p.data || etagOf(p.data) !== p.etag)) return refusal(400, 'InvalidPart');
      // S3's rule: every part but the last is 5 MiB or more.
      if (parts.slice(0, -1).some(p => p.data!.length < 5 * 1024 * 1024)) return refusal(400, 'EntityTooSmall');
      objects.set(r.key, { body: Buffer.concat(parts.map(p => p.data!)), type: up.type });
      unfinished.delete(id);
      return answer(`<CompleteMultipartUploadResult><ETag>x</ETag></CompleteMultipartUploadResult>`, 200);
    }
    if (r.method === 'PUT') { objects.set(r.key, { body: Buffer.from(r.body), type: r.headers['content-type'] ?? '' }); return answer(null, 200); }
    return common(r);
  }

  function azureAnswer(r: SeenRequest): Response {
    if (r.method === 'PUT' && r.query.get('comp') === 'block') {
      const at = unfinished.get(r.key) ?? { key: r.key, type: '', startedAt: '', parts: new Map<string, Buffer>() };
      at.parts.set(r.query.get('blockid')!, Buffer.from(r.body));
      unfinished.set(r.key, at);
      return answer(null, 201);
    }
    if (r.method === 'PUT' && r.query.get('comp') === 'blocklist') {
      const at = unfinished.get(r.key);
      const blocks = [...r.body.toString().matchAll(/<Latest>(.*?)<\/Latest>/g)].map(m => at?.parts.get(m[1]!));
      if (blocks.some(b => !b)) return refusal(400, 'InvalidBlockList');
      objects.set(r.key, { body: Buffer.concat(blocks as Buffer[]), type: r.headers['x-ms-blob-content-type'] ?? '' });
      unfinished.delete(r.key);
      return answer(null, 201);
    }
    if (r.method === 'PUT') {
      if (r.headers['x-ms-blob-type'] !== 'BlockBlob') return refusal(400, 'MissingRequiredHeader');
      objects.set(r.key, { body: Buffer.from(r.body), type: r.headers['content-type'] ?? '' });
      return answer(null, 201);
    }
    return common(r);
  }

  function common(r: SeenRequest): Response {
    if (r.method === 'DELETE') return objects.delete(r.key) ? answer(null, 202) : refusal(404, 'NotFound');
    if (r.method === 'GET' && !r.key) return answer('<List><IsTruncated>false</IsTruncated></List>', 200);
    if (r.method === 'GET' || r.method === 'HEAD') return readObject(r);
    return refusal(405, 'MethodNotAllowed');
  }

  const fake: FakeObjectStore = { objects, unfinished, requests: [], before: null, store: null as unknown as BlobStore };
  const send = async (url: string, init: { method: string; headers: Record<string, string>; body?: Buffer }): Promise<Response> => {
    const u = new URL(url);
    const r: SeenRequest = {
      method: init.method, key: u.pathname.split('/').slice(2).map(decodeURIComponent).join('/'), query: u.searchParams,
      headers: init.headers, body: init.body ?? Buffer.alloc(0),
    };
    fake.requests.push(`${r.method} ${[...u.searchParams.keys()].join(',')}`.trim());
    if (kind === 'azure') {
      const headers = { ...init.headers, ...(init.body ? { 'content-length': String(init.body.length) } : {}) };
      delete (headers as Record<string, string>).authorization;
      const expected = azureSharedKey({ method: r.method, accountName: 'acct', accountKey: ACCOUNT_KEY, path: u.pathname, query: Object.fromEntries(u.searchParams), headers });
      if (init.headers.authorization !== expected) return refusal(403, 'AuthenticationFailed');
    }
    const own = await fake.before?.(r);
    if (own) return own;
    if (init.body) meter.wrote(init.body.length);
    return kind === 's3' ? s3Answer(r) : azureAnswer(r);
  };
  fake.store = kind === 's3'
    ? createS3Store({ kind: 's3', endpoint: 'https://files.example', region: 'r', bucket: 'b', accessKeyId: 'id', secretAccessKey: 'key' }, send)
    : createAzureStore({ kind: 'azure', accountName: 'acct', container: 'c', accountKey: ACCOUNT_KEY }, send);
  return fake;
}
