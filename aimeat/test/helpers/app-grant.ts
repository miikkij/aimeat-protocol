/**
 * @file test/helpers/app-grant.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A hosted app's own token, taken the way a real app takes it: the owner publishes the app,
 *   the app asks with PKCE, the owner consents, and the code becomes the token. One copy for a suite that
 *   needs an app as a caller; a suite that tests the grant itself keeps its own calls.
 * @structure appTokenByGrant() · askApp() · approveApp()
 * @usage const token = await appTokenByGrant(BASE, { owner: 'alice', ownerToken, filename: 'notes.html', scope: 'memory:write' });
 * @version-history
 *   2026-12-27 — askApp(): the app's question alone, for a suite that reads the consent page before the person answers.
 *   2026-12-24 — approveApp(): the PKCE round alone, for an app that is already published and a person who
 *     is not its owner. It returns the whole token answer.
 *   v1.0.0 — 2026-12-23 — Initial (coherence review of portion 42, C2).
 */
import { createHash, randomBytes } from 'node:crypto';

const REDIRECT = 'http://localhost:9911/callback';

async function post(base: string, path: string, body: unknown, token?: string) {
  const res = await fetch(`${base}${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body),
  });
  const answer = await res.json() as any;
  if (!res.ok) throw new Error(`${path} ${res.status}: ${JSON.stringify(answer?.error ?? answer)}`);
  return answer;
}

/** The published app `owner/filename` asks; `approve` is the person's yes and the exchange of the code. */
export async function askApp(base: string, opts: { app: string; scope: string; redirectUri?: string }): Promise<{
  requestId: string; approve: (token: string) => Promise<{ access_token: string; refresh_token: string }>;
}> {
  const redirect = opts.redirectUri ?? REDIRECT;
  const verifier = randomBytes(32).toString('base64url');
  const query = new URLSearchParams({
    app: opts.app, response_type: 'code', scope: opts.scope, redirect_uri: redirect,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
  });
  const asked = await fetch(`${base}/v1/app-grants/authorize?${query}`, { redirect: 'manual' });
  const request = /req=([^&]+)/.exec(asked.headers.get('location') ?? '')?.[1];
  if (!request) throw new Error(`/v1/app-grants/authorize ${asked.status}: no consent page`);
  const requestId = decodeURIComponent(request);
  return {
    requestId,
    approve: async (token) => {
      const consent = await post(base, '/v1/app-grants/authorize-consent', { request_id: requestId }, token);
      const code = new URL(consent.data.redirect_url).searchParams.get('code') ?? '';
      return (await post(base, '/v1/app-grants/token', { grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirect })).data;
    },
  };
}

/** `token`'s person approves the published app `owner/filename` and the app exchanges the code. Throws as below. */
export async function approveApp(
  base: string, opts: { app: string; scope: string; token: string; redirectUri?: string },
): Promise<{ access_token: string; refresh_token: string }> {
  return (await askApp(base, opts)).approve(opts.token);
}

/** Throws with the step and the node's answer when a step is refused. `scope` is the words with a space between. */
export async function appTokenByGrant(base: string, opts: { owner: string; ownerToken: string; filename: string; scope: string }): Promise<string> {
  await post(base, '/v1/apps', {
    filename: opts.filename, content: Buffer.from('<!DOCTYPE html><html><body>app</body></html>').toString('base64'),
    name: 'Grant Probe', description: 'An app a test acts as', category: 'utility',
  }, opts.ownerToken);
  return (await approveApp(base, { app: `${opts.owner}/${opts.filename}`, scope: opts.scope, token: opts.ownerToken })).access_token;
}
