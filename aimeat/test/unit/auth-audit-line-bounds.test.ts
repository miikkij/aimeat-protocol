/**
 * @file auth-audit-line-bounds.test.ts
 * @description One line of the refusal log (src/services/security/auth-audit.ts) has a bounded length whatever
 *   the request's headers hold, and the credential's kind is one of a fixed list, so no text of the
 *   Authorization header is written (security review portion 66, F-c28c89e920). The ordinary lines keep
 *   their host, their kind and their digest.
 * @usage cd aimeat && pnpm exec vitest run test/unit/auth-audit-line-bounds.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 66).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  configureAuthAuditForTest, recordAuthFailure, credentialDigest, onAuthFailureRecorded, type AuthFailureContext, type RefusalLineFields,
} from '../../src/services/security/auth-audit.js';

let dir = '';
let file = '';
let heard: RefusalLineFields[] = [];
let stop: () => void = () => {};
const REFUSED = { status: 401 as const, code: 'AUTH_REQUIRED', reason: 'Authentication required' };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'aimeat-audit-bounds-'));
  file = join(dir, 'auth-failures.log');
  configureAuthAuditForTest(file, 1024 * 1024);
  heard = [];
  stop = onAuthFailureRecorded((f) => { heard.push(f); });
});
afterEach(() => {
  stop();
  configureAuthAuditForTest('', 0);
  rmSync(dir, { recursive: true, force: true });
});

/** The one line written for a request, as text and parsed. */
function lineOf(over: Partial<AuthFailureContext>) {
  recordAuthFailure({ method: 'GET', path: '/v1/x', ip: '203.0.113.9', host: 'node.example', userAgent: 'curl/8', hasCookie: false, ...over }, REFUSED);
  const text = readFileSync(file, 'utf-8').trim().split('\n').at(-1)!;
  return { text, row: JSON.parse(text) as RefusalLineFields };
}

describe('the length of a line', () => {
  it('does not grow with the host, the scheme, the path, the agent or the address', () => {
    const long = 'a'.repeat(15_000);
    const { text, row } = lineOf({ host: long, authorization: `${long} b`, path: `/${long}`, userAgent: long, ip: long });
    expect(row.host).toBe('a'.repeat(255));
    expect(row.credential).toBe('other');
    expect(text.length).toBeLessThan(3000);
    // The export and the usage watch get the same bounded fields.
    expect(heard[0]).toMatchObject({ host: 'a'.repeat(255), credential: 'other' });
  });
});

describe('the kind of the credential', () => {
  it('never holds text the caller wrote before the space', () => {
    const { text, row } = lineOf({ authorization: 'my-Secret-Value-1234 rest' });
    expect(row.credential).toBe('other');
    expect(text.toLowerCase()).not.toContain('my-secret-value');
    expect(row.credential_digest).toBe(credentialDigest('rest'));
  });

  const kept: Array<[string, string]> = [
    ['Bearer eyJabc.def.ghi', 'bearer-jwt'], ['bearer pat-abcdefgh', 'pat'], ['Bearer some-opaque-token', 'bearer'],
    ['Basic YWxpY2U6eA==', 'basic'], ['DPoP eyJabc.def.ghi', 'dpop-jwt'], ['some-opaque-token', 'raw'],
  ];
  for (const [authorization, kind] of kept) {
    it(`stays ${kind} for "${authorization.split(' ')[0]}"`, () => {
      const { row } = lineOf({ authorization });
      expect(row.credential).toBe(kind);
      expect(row.credential_digest).toBe(credentialDigest(authorization.includes(' ') ? authorization.split(' ')[1] : authorization));
    });
  }

  it('stays cookie and none, with the host as sent', () => {
    expect(lineOf({ hasCookie: true }).row).toMatchObject({ credential: 'cookie', host: 'node.example' });
    expect(lineOf({}).row).toMatchObject({ credential: 'none', host: 'node.example' });
  });
});
