/**
 * @file src/storage/blob/azure-client.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A BlobStore on one Azure Blob Storage container, authorised either with the account
 *   key (Shared Key signing, learn.microsoft.com/rest/api/storageservices/authorize-with-shared-key)
 *   or with a container SAS appended to every request. Written against the REST protocol for the
 *   reason s3-client.ts gives: a store a person connects must send through safeFetch. Works the same
 *   against Azurite, Microsoft's local emulator, whose endpoint carries the account in its path.
 *   Also reads the two forms people copy out of the Azure portal: a connection string and a container
 *   SAS URL (parseAzureConnection).
 * @structure azureSharedKey · azureBlobSas · parseAzureConnection · createAzureStore
 * @usage const store = createAzureStore({ kind: 'azure', accountName: 'acct', container: 'files', accountKey }, fetch);
 * @version-history
 *   2026-12-30 — An address loses its trailing slashes in one pass (stripTrailingSlashes; CodeQL #1991, #1992).
 *   2026-12-26 — The download name comes from utils/file-download-headers.ts (security review portion 76).
 *   2026-12-26 — startPieces: a blob written as blocks; a ranged read may name the blob's etag (a file
 *     moves between stores in pieces, blob-pieces.ts).
 *   2026-12-25 — get() takes the most it may read, and getRange() holds no more than the range
 *     (security review portion 59, F-c0af0b437c).
 *   v1.2.0 — 2026-12-13 — A write SAS grants create only ('c'), so it cannot overwrite the blob after the
 *     upload is complete (review in portions, unit M2).
 *   v1.1.0 — 2026-10-31 — head() and signedUrl(): a service SAS for one blob, so a large file is written
 *     and read straight from the container (wish-suuret-tiedostot-virtaavat-aimeat-io-n-l-pi-ilman-koko-tiedo).
 *   v1.0.0 — 2026-10-29 — Initial (wish-tiedostot-azure-blob-storageen-tai-aws-s3-een-noden-yhteinen).
 */
import { createHmac } from 'node:crypto';
import { BlobStoreError, strongEtag, type AzureSpec, type BlobFetch, type BlobListPage, type BlobStore } from './blob-types.js';
import { bodyBuffer, bodyRange, bodyText, drain, failure, uriEncode, xmlValue, xmlValues } from './blob-http.js';
import { attachmentDisposition } from '../../utils/file-download-headers.js';
import { stripTrailingSlashes } from '../../utils/url-validator.js';

const API_VERSION = '2021-08-06';

/**
 * The Shared Key signature of one request. `path` is the encoded path as sent; `query` the decoded
 * parameters; `headers` every header sent, in lower case. Exported so a unit test holds it to a
 * known value.
 */
export function azureSharedKey(input: {
  method: string; accountName: string; accountKey: string; path: string;
  query: Record<string, string>; headers: Record<string, string>;
}): string {
  const h = input.headers;
  const length = h['content-length'] && h['content-length'] !== '0' ? h['content-length'] : '';
  const msHeaders = Object.keys(h).filter(k => k.startsWith('x-ms-')).sort()
    .map(k => `${k}:${h[k].trim()}\n`).join('');
  const params = Object.entries(input.query).map(([k, v]) => [k.toLowerCase(), v] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const resource = `/${input.accountName}${input.path}` + params.map(([k, v]) => `\n${k}:${v}`).join('');
  const stringToSign = [
    input.method, h['content-encoding'] ?? '', h['content-language'] ?? '', length, h['content-md5'] ?? '',
    h['content-type'] ?? '', '', h['if-modified-since'] ?? '', h['if-match'] ?? '', h['if-none-match'] ?? '',
    h['if-unmodified-since'] ?? '', h['range'] ?? '',
  ].join('\n') + '\n' + msHeaders + resource;
  const sig = createHmac('sha256', Buffer.from(input.accountKey, 'base64')).update(stringToSign, 'utf8').digest('base64');
  return `SharedKey ${input.accountName}:${sig}`;
}

/**
 * The query of a service SAS for one blob (learn.microsoft.com/rest/api/storageservices/create-service-sas),
 * signed with the account key: `r` to read it, `cw` to create or replace it, from five minutes ago (a
 * client clock running behind) to `expiry`. A read SAS can name the content type and the
 * Content-Disposition the store answers with. Exported so a unit test holds the string to sign.
 */
export function azureBlobSas(input: {
  accountName: string; accountKey: string; container: string; blob: string;
  permissions: 'r' | 'c'; start: Date; expiry: Date; https: boolean;
  contentType?: string; disposition?: string;
}): string {
  const iso = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, 'Z');
  const st = iso(input.start);
  const se = iso(input.expiry);
  const spr = input.https ? 'https' : 'https,http';
  const rscd = input.disposition ?? '';
  const rsct = input.contentType ?? '';
  const stringToSign = [
    input.permissions, st, se, `/blob/${input.accountName}/${input.container}/${input.blob}`,
    '', '', spr, API_VERSION, 'b', '', '', '', rscd, '', '', rsct,
  ].join('\n');
  const sig = createHmac('sha256', Buffer.from(input.accountKey, 'base64')).update(stringToSign, 'utf8').digest('base64');
  const q: Array<[string, string]> = [['sv', API_VERSION], ['st', st], ['se', se], ['sr', 'b'], ['sp', input.permissions], ['spr', spr]];
  if (rscd) q.push(['rscd', rscd]);
  if (rsct) q.push(['rsct', rsct]);
  q.push(['sig', sig]);
  return q.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
}

/**
 * The parts of an Azure connection string (`AccountName=…;AccountKey=…[;BlobEndpoint=…]`) or of a
 * container SAS URL (`https://<account>.blob.core.windows.net/<container>?sv=…&sig=…`). `container`
 * is set only by a SAS URL, which names one. Null when the text is neither.
 */
export function parseAzureConnection(text: string): Partial<AzureSpec> | null {
  const s = text.trim();
  if (/^https?:\/\//i.test(s)) {
    if (!URL.canParse(s)) return null;
    const u = new URL(s);
    const sas = u.search.replace(/^\?/, '');
    if (!sas.includes('sig=')) return null;
    const parts = u.pathname.split('/').filter(Boolean);
    const dotted = u.hostname.match(/^([a-z0-9]+)\.blob\./i);
    // An address without the account in its host name (Azurite) carries it as the first path part.
    const accountName = dotted ? dotted[1] : parts.shift();
    const container = parts.shift();
    if (!accountName || !container) return null;
    const endpoint = dotted ? `${u.protocol}//${u.host}` : `${u.protocol}//${u.host}/${accountName}`;
    return { accountName, container: decodeURIComponent(container), sasToken: sas, endpoint };
  }
  const fields: Record<string, string> = {};
  for (const part of s.split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0) fields[part.slice(0, eq).trim().toLowerCase()] = part.slice(eq + 1).trim();
  }
  const accountName = fields.accountname;
  if (!accountName || !(fields.accountkey || fields.sharedaccesssignature)) return null;
  const protocol = fields.defaultendpointsprotocol || 'https';
  const endpoint = fields.blobendpoint
    || `${protocol}://${accountName}.blob.${fields.endpointsuffix || 'core.windows.net'}`;
  return {
    accountName, endpoint: stripTrailingSlashes(endpoint),
    ...(fields.accountkey ? { accountKey: fields.accountkey } : { sasToken: fields.sharedaccesssignature.replace(/^\?/, '') }),
  };
}

export function createAzureStore(spec: AzureSpec, send: BlobFetch): BlobStore {
  const endpoint = stripTrailingSlashes(spec.endpoint?.trim() || `https://${spec.accountName}.blob.core.windows.net`);
  const base = new URL(endpoint);
  const basePath = stripTrailingSlashes(base.pathname);
  const label = `azure container "${spec.container}" in account ${spec.accountName}`;

  async function request(method: string, key: string | null, opts: {
    query?: Record<string, string>; body?: Buffer; headers?: Record<string, string>;
  } = {}): Promise<Response> {
    const path = `${basePath}/${uriEncode(spec.container, false)}${key !== null ? `/${uriEncode(key, true)}` : ''}`;
    const query = opts.query ?? {};
    const headers: Record<string, string> = {
      'x-ms-date': new Date().toUTCString(),
      'x-ms-version': API_VERSION,
      ...Object.fromEntries(Object.entries(opts.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v])),
    };
    if (opts.body) headers['content-length'] = String(opts.body.length);
    const params = Object.entries(query).map(([k, v]) => `${uriEncode(k, false)}=${uriEncode(v, false)}`);
    if (spec.accountKey) {
      headers.authorization = azureSharedKey({ method, accountName: spec.accountName, accountKey: spec.accountKey, path, query, headers });
    } else if (spec.sasToken) {
      params.push(spec.sasToken.replace(/^\?/, ''));
    }
    // fetch sets Content-Length from the body itself; sending it as well is refused by undici.
    const sendHeaders = { ...headers };
    delete sendHeaders['content-length'];
    const url = `${base.protocol}//${base.host}${path}${params.length ? `?${params.join('&')}` : ''}`;
    try {
      return await send(url, { method, headers: sendHeaders, body: opts.body });
    } catch (err) {
      throw new BlobStoreError(`${method} could not reach ${label}: ${err instanceof Error ? err.message : String(err)}`, 0, 'UNREACHABLE');
    }
  }

  async function remove(key: string): Promise<void> {
    const res = await request('DELETE', key);
    if (!res.ok && res.status !== 404) throw await failure(res, 'Removing an object', label);
    await drain(res);
  }

  return {
    kind: 'azure',
    describe: () => label,

    async put(key, data, contentType) {
      const res = await request('PUT', key, {
        body: data, headers: { 'x-ms-blob-type': 'BlockBlob', 'content-type': contentType || 'application/octet-stream' },
      });
      if (!res.ok) throw await failure(res, 'Storing an object', label);
      await drain(res);
    },

    async get(key, maxBytes) {
      const res = await request('GET', key);
      if (res.status === 404) { await drain(res); return null; }
      if (!res.ok) throw await failure(res, 'Reading an object', label);
      return bodyBuffer(res, label, maxBytes);
    },

    async getRange(key, start, length, etag) {
      if (length <= 0) return Buffer.alloc(0);
      const res = await request('GET', key, { headers: { 'x-ms-range': `bytes=${start}-${start + length - 1}`, ...(etag ? { 'if-match': etag } : {}) } });
      if (res.status === 404) { await drain(res); return null; }
      // 416: the range starts past the end of a blob that exists, which reads as no bytes.
      if (res.status === 416) { await drain(res); return Buffer.alloc(0); }
      if (!res.ok) throw await failure(res, 'Reading part of an object', label);
      return bodyRange(res, label, start, length);
    },

    delete: remove,

    // Put Block and Put Block List (learn.microsoft.com/rest/api/storageservices/put-block-list): the
    // blocks are no blob until a list commits them. Azure removes uncommitted blocks after a week, so
    // there is no list of unfinished uploads to sweep.
    async startPieces(key, contentType) {
      let count = 0;
      // Every id of one blob has the same length, as Azure asks.
      const blockId = (i: number) => Buffer.from(String(i).padStart(8, '0')).toString('base64');
      const commit = async (blocks: number) => {
        const xml = `<?xml version="1.0" encoding="utf-8"?><BlockList>${Array.from({ length: blocks }, (_, i) => `<Latest>${blockId(i)}</Latest>`).join('')}</BlockList>`;
        const res = await request('PUT', key, {
          query: { comp: 'blocklist' }, body: Buffer.from(xml),
          headers: { 'content-type': 'application/xml', 'x-ms-blob-content-type': contentType || 'application/octet-stream' },
        });
        if (!res.ok) throw await failure(res, 'Completing an upload in pieces', label);
        await drain(res);
      };
      return {
        async put(piece) {
          const res = await request('PUT', key, { query: { comp: 'block', blockid: blockId(count) }, body: piece });
          if (!res.ok) throw await failure(res, 'Storing a piece of an object', label);
          await drain(res);
          count++;
        },
        complete: () => commit(count),
        // Azure has no request that aborts: an empty list drops the blocks, and the empty blob it makes is removed.
        async abort() {
          await commit(0);
          await remove(key);
        },
      };
    },

    async head(key) {
      const res = await request('HEAD', key);
      await drain(res);
      if (res.status === 404) return null;
      if (!res.ok) throw await failure(res, 'Reading an object\'s size', label);
      return { size: Number(res.headers.get('content-length') ?? 0), contentType: res.headers.get('content-type') ?? 'application/octet-stream', ...strongEtag(res.headers) };
    },

    // Only the account key signs a SAS; a store connected with a container SAS has nothing to sign with,
    // and handing that SAS out would give the client the whole container.
    signedUrl(key, op) {
      if (!spec.accountKey) return null;
      const now = Date.now();
      const sas = azureBlobSas({
        accountName: spec.accountName, accountKey: spec.accountKey, container: spec.container, blob: key,
        // Create only: the address writes a blob that does not exist yet and cannot overwrite it after
        // the upload is complete (review in portions, unit M2).
        permissions: op.kind === 'write' ? 'c' : 'r',
        start: new Date(now - 5 * 60_000), expiry: new Date(now + op.expiresInSec * 1000),
        https: base.protocol === 'https:',
        ...(op.kind === 'read' && op.contentType ? { contentType: op.contentType } : {}),
        ...(op.kind === 'read' && op.filename ? { disposition: attachmentDisposition(op.filename) } : {}),
      });
      const path = `${basePath}/${uriEncode(spec.container, false)}/${uriEncode(key, true)}`;
      return `${base.protocol}//${base.host}${path}?${sas}`;
    },

    async list(prefix, next): Promise<BlobListPage> {
      const query: Record<string, string> = { restype: 'container', comp: 'list', prefix, maxresults: '1000' };
      if (next) query.marker = next;
      const res = await request('GET', null, { query });
      if (!res.ok) throw await failure(res, 'Listing objects', label);
      const xml = await bodyText(res, label);
      const objects = xmlValues(xml, 'Blob', true).map(b => {
        const modified = xmlValue(b, 'Last-Modified');
        return {
          key: xmlValue(b, 'Name') ?? '',
          lastModified: modified ? new Date(modified).toISOString() : '',
          size: Number(xmlValue(b, 'Content-Length') ?? 0),
        };
      }).filter(o => o.key);
      const marker = xmlValue(xml, 'NextMarker');
      return marker ? { objects, next: marker } : { objects };
    },
  };
}
