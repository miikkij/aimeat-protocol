/**
 * @file test/helpers/app-grant.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A hosted app's own token, taken the way a real app takes it: the owner publishes the app,
 *   the app asks with PKCE, the owner consents, and the code becomes the token. One copy for a suite that
 *   needs an app as a caller; a suite that tests the grant itself keeps its own calls.
 * @structure appTokenByGrant()
 * @usage const token = await appTokenByGrant(BASE, { owner: 'alice', ownerToken, filename: 'notes.html', scope: 'memory:write' });
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (coherence review of portion 42, C2).
 */
import { createHash, randomBytes } from 'node:crypto';

const REDIRECT = 'http://localhost:9911/callback';

/** Throws with the step and the node's answer when a step is refused. `scope` is the words with a space between. */
export async function appTokenByGrant(base: string, opts: { owner: string; ownerToken: string; filename: string; scope: string }): Promise<string> {
  const post = async (path: string, body: unknown, token?: string) => {
    const res = await fetch(`${base}${path}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body),
    });
    const answer = await res.json() as any;
    if (!res.ok) throw new Error(`${path} ${res.status}: ${JSON.stringify(answer?.error ?? answer)}`);
    return answer;
  };
  await post('/v1/apps', {
    filename: opts.filename, content: Buffer.from('<!DOCTYPE html><html><body>app</body></html>').toString('base64'),
    name: 'Grant Probe', description: 'An app a test acts as', category: 'utility',
  }, opts.ownerToken);
  const verifier = randomBytes(32).toString('base64url');
  const query = new URLSearchParams({
    app: `${opts.owner}/${opts.filename}`, response_type: 'code', scope: opts.scope, redirect_uri: REDIRECT,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
  });
  const asked = await fetch(`${base}/v1/app-grants/authorize?${query}`, { redirect: 'manual' });
  const request = /req=([^&]+)/.exec(asked.headers.get('location') ?? '')?.[1];
  if (!request) throw new Error(`/v1/app-grants/authorize ${asked.status}: no consent page`);
  const consent = await post('/v1/app-grants/authorize-consent', { request_id: decodeURIComponent(request) }, opts.ownerToken);
  const code = new URL(consent.data.redirect_url).searchParams.get('code') ?? '';
  const answer = await post('/v1/app-grants/token', { grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: REDIRECT });
  return answer.data.access_token as string;
}
