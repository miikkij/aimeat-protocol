/**
 * @file test/unit/usage-watch-route-words.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The erasure of an account in the paths the usage watch keeps: a path with a doubled slash,
 *   as Express hands it to the recorder, and an account named as a word of another route's pattern.
 * @usage cd aimeat && pnpm exec vitest run test/unit/usage-watch-route-words.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (change-prover, security review portion 49).
 */
import { describe, it, expect } from 'vitest';
import type { AddressInfo } from 'node:net';
import { request } from 'node:http';
import express from 'express';
import { watchRenamer } from '../../src/services/usage-watch/person-names.js';

const NODE = 'uwd-node';
const T = 600_000;
const line = (act: string, target: string) => ({ at: '', stream: 'refusal' as const, act, target, status: 403, code: 'FORBIDDEN', outcome: 'refused', actor: '', source: '', ref: '' });
const renamed = (name: string, act: string, target: string) => watchRenamer({ name, ghii: `${name}@${NODE}` }, 'erased:x').line(line(act, target));

/** The path the recorders write (req.path) for a request sent as it is. */
async function pathOf(sent: string): Promise<string> {
  const app = express();
  let seen = '';
  app.use((req, res) => { seen = req.path; res.status(404).end(); });
  const server = app.listen(0, '127.0.0.1');
  await new Promise(r => server.once('listening', r));
  await new Promise<void>((resolve, reject) => {
    request({ host: '127.0.0.1', port: (server.address() as AddressInfo).port, path: sent }, res => { res.resume(); res.on('end', resolve); }).on('error', reject).end();
  });
  await new Promise(r => server.close(r));
  return seen;
}

describe('the path of a request about an erased account', () => {
  // person-names.ts: a word of the route stays, the account's segment does not.
  it.each(['/v1/owners/alice/exports', '//v1/owners/alice/exports', '/v1//owners/alice/exports'])('loses the account: %s', async (sent) => {
    const path = await pathOf(sent);
    expect(path).toBe(sent);
    const after = renamed('alice', `GET ${path}`, path);
    expect.soft(after.act).not.toContain('alice');
    expect.soft(after.target).not.toContain('alice');
  }, T);

  // openapi.yaml: /v1/ghii/login has POST only; GET /v1/ghii/{ghii} reads the profile of the account.
  it('loses an account named login where the request read its profile', () => {
    const after = renamed('login', 'GET /v1/ghii/login', '/v1/ghii/login');
    expect.soft(after.act).toBe('GET /v1/ghii/erased:x');
    expect.soft(after.target).toBe('/v1/ghii/erased:x');
    expect.soft(renamed('login', 'POST /v1/ghii/login', '/v1/ghii/login')).toMatchObject({ act: 'POST /v1/ghii/login', target: '/v1/ghii/login' });
  }, T);
});
