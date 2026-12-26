/**
 * @file test/unit/redact-credentials.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What utils/redact-credentials.ts takes out of text and what it leaves: an Authorization
 *   header of any scheme loses its credential and not only the scheme's name, the secret keys of a file
 *   store are known by name, and an id, a digest or an ordinary word stays readable.
 * @usage cd aimeat && pnpm exec vitest run test/unit/redact-credentials.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 76).
 */
import { describe, it, expect } from 'vitest';
import { carriesCredentialField, isCredentialFieldName, redactCredentialText, redactCredentials } from '../../src/utils/redact-credentials.js';
import { threadCpuMs } from '../helpers/thread-cpu.js';

const b64 = (s: string, as: BufferEncoding = 'utf8'): string => Buffer.from(s, as).toString('base64');
const PAIR = b64('alice:correct horse 9');
const KEY = 'wJalrXUtnFEMIK7MDENGbPxRfiCY';

describe('an Authorization header in text', () => {
  const cases: Array<[string, string, string]> = [
    ['Basic', `Authorization: Basic ${PAIR}`, PAIR],
    ['Basic in JSON', `{"authorization":"Basic ${PAIR}","accept":"*/*"}`, PAIR],
    ['Basic in JSON inside a string', `{\\"authorization\\":\\"Basic ${PAIR}\\"}`, PAIR],
    ['Basic of a proxy', `proxy-authorization=Basic ${PAIR}`, PAIR],
    ['Basic with a password that is not UTF-8', `sent Basic ${b64('alice:s\u00e4\u00e4', 'latin1')}`, b64('alice:s\u00e4\u00e4', 'latin1')],
    ['Basic without the header name', `upstream refused Basic ${PAIR}`, PAIR],
    ['Token', `Authorization: Token ${KEY}`, KEY],
    ['Key', `Authorization: Key ${KEY}`, KEY],
    ['SharedKey', `Authorization: SharedKey acct:${KEY}=`, KEY],
    ['Digest', 'Authorization: Digest username="alice", realm="r", response="6629fae49393a053"', '6629fae49393a053'],
    ['AWS4-HMAC-SHA256', 'Authorization: AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20130524/eu/s3/aws4_request, SignedHeaders=host;range, Signature=f0e8bdb87c96', 'f0e8bdb87c96'],
  ];
  for (const [label, text, secret] of cases) {
    it(`loses the credential of ${label}`, () => {
      expect(redactCredentialText(text)).not.toContain(secret);
    });
  }

  it('keeps what stands after the header', () => {
    const out = redactCredentialText(`{"authorization":"Basic ${PAIR}","accept":"text/plain"} status 401`);
    expect(out).toContain('"accept":"text/plain"} status 401');
  });

  it('keeps a sentence about a scheme readable', () => {
    for (const text of ['Basic authentication required', 'Basic Overview of the plan', 'WWW-Authenticate: Basic realm="files"', 'Basic access is off for organism fbb51de5']) {
      expect(redactCredentialText(text)).toBe(text);
    }
    expect(redactCredentialText('authorization: token required by the server')).toContain('required by the server');
  });

  it('reads a long text without a slow match', () => {
    const text = `authorization: digest ${'a="'.repeat(20_000)} ${'authorization '.repeat(20_000)}`;
    const started = threadCpuMs();
    redactCredentialText(text);
    expect(threadCpuMs() - started).toBeLessThan(2_000);
  });
});

describe('the secret keys of a file store', () => {
  it('are taken out of text under every spelling', () => {
    for (const text of [
      `AWS_SECRET_ACCESS_KEY=${KEY}`, `"secretAccessKey":"${KEY}"`, `s3SecretAccessKey: '${KEY}'`, `secret_access_key=${KEY}`,
      `secretKey=${KEY}`, `{\\"secretAccessKey\\":\\"${KEY}\\"}`, `SharedAccessKey=${KEY}`,
    ]) expect(redactCredentialText(text), text).not.toContain(KEY);
    const conn = redactCredentialText(`AccountName=acct;AccountKey=${KEY}==;EndpointSuffix=core.windows.net`);
    expect(conn).not.toContain(KEY);
    expect(conn).toContain('AccountName=acct;');
    expect(conn).toContain(';EndpointSuffix=core.windows.net');
  });

  it('are masked as a field, and an answer that holds one is not kept', () => {
    for (const name of ['secretAccessKey', 'secret_access_key', 's3SecretAccessKey', 'AWS_SECRET_ACCESS_KEY', 'accountKey', 'SharedAccessKey', 'sharedAccessSignature']) {
      expect(isCredentialFieldName(name), name).toBe(true);
    }
    expect(JSON.stringify(redactCredentials({ store: { bucket: 'files', secretAccessKey: KEY } }))).not.toContain(KEY);
    expect(carriesCredentialField({ store: { accountKey: KEY } })).toBe(true);
  });
});

describe('what stays readable', () => {
  it('the id of a key, an id, a digest and a record key', () => {
    for (const name of ['accessKeyId', 'access_key_id', 'accountName', 'accountId', 'keyName', 'key', 'secretary']) {
      expect(isCredentialFieldName(name), name).toBe(false);
    }
    for (const text of [
      'accessKeyId=AKIAIOSFODNN7EXAMPLE', 'organism fbb51de5-609b-41e5-ad9f-8dd2cc76cbe1 read',
      'sha256 e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855', 'accountName: acct',
      'secretAccessKey is missing', 'key: organism.x.meta',
    ]) expect(redactCredentialText(text)).toBe(text);
  });
});
