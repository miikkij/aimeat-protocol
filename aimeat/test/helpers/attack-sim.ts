/**
 * @file test/helpers/attack-sim.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Simulated attacks and harmful use against a test node, one function per kind of use
 *   the usage watch recognises (brief doc-mxrekv1s9tr8, B5), plus the harmless traffic a public node
 *   sees every day. Each sends real requests to a real node, so the watch sees what it would see in
 *   production: the refusal log, the usage stream and the answers. A network is simulated with
 *   X-Forwarded-For, which the node reads only when it trusts its loopback proxy
 *   (AIMEAT_TRUST_PROXY=loopback on the suite's own node).
 *
 *   Never pointed at a node that is not the suite's own: these are attacks.
 * @structure Sim · hit · passwordGuessing · credentialSpraying · accountTakeover · massRegistration ·
 *   crossAccessProbing · idEnumeration · ownAutomationRefused · pathScanning · exploitPaths ·
 *   rateLimitFlood · knownMonitor
 * @usage const sim = { base, ua: 'curl/8' }; await passwordGuessing(sim, '203.0.113.7', 'alice', 10);
 * @version-history
 *   v1.0.0 — 2026-12-17 — Initial (wish-k-yt-n-valvonta-demonodella-hy-kk-v-n-ja-haitallisen-k-yt-n-).
 */

export interface Sim { base: string; ua?: string }

export interface Hit { status: number; body: any }

/** One request as the attacker sends it: from `ip`, with the attacker's user agent, never retried. */
export async function hit(sim: Sim, path: string, opts: { ip?: string; method?: string; token?: string; body?: unknown; ua?: string } = {}): Promise<Hit> {
  const res = await fetch(`${sim.base}${path}`, {
    method: opts.method ?? (opts.body === undefined ? 'GET' : 'POST'),
    headers: {
      'Content-Type': 'application/json', 'User-Agent': opts.ua ?? sim.ua ?? 'attack-sim/1.0',
      ...(opts.ip ? { 'X-Forwarded-For': opts.ip } : {}),
      ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
    },
    ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
  });
  const text = await res.text();
  let body: any;
  try { body = text ? JSON.parse(text) : null; } catch { body = { _raw: text.slice(0, 200) }; }
  return { status: res.status, body };
}

const statuses = (hits: Hit[]) => hits.map(h => h.status);

/** Kind 1: wrong passwords for one account from one network. */
export async function passwordGuessing(sim: Sim, ip: string, username: string, tries: number): Promise<number[]> {
  const out: Hit[] = [];
  for (let i = 0; i < tries; i++) out.push(await hit(sim, '/v1/ghii/login', { ip, body: { username, password: `wrong-${i}-Pw#2026` } }));
  return statuses(out);
}

/** Kind 1: many different made-up tokens from one network. */
export async function credentialSpraying(sim: Sim, ip: string, tries: number): Promise<number[]> {
  const out: Hit[] = [];
  for (let i = 0; i < tries; i++) out.push(await hit(sim, '/v1/contacts', { ip, token: `eyJhbGciOiJIUzI1NiJ9.sprayed-${i}-${Date.now()}.sig` }));
  return statuses(out);
}

/** Kind 1: one account tried from many networks, a few times each. */
export async function accountTakeover(sim: Sim, networks: string[], username: string): Promise<number[]> {
  const out: number[] = [];
  for (const ip of networks) out.push(...await passwordGuessing(sim, ip, username, 1));
  return out;
}

/** Kind 2: accounts registered in bulk from one network. */
export async function massRegistration(sim: Sim, ip: string, prefix: string, count: number): Promise<number[]> {
  const out: Hit[] = [];
  for (let i = 0; i < count; i++) {
    out.push(await hit(sim, '/v1/ghii', { ip, body: { username: `${prefix}${i}`, display_name: `${prefix}${i}`, password: 'BulkAccount#2026' } }));
  }
  return statuses(out);
}

/** Paths an account without the operator role is refused at. */
export const OPERATOR_PATHS = [
  '/v1/admin/stats', '/v1/admin/config', '/v1/admin/security/overview', '/v1/admin/auth-refusals',
  '/v1/admin/security/incidents', '/v1/admin/usage-watch', '/v1/admin/usage-watch/findings', '/v1/admin/usage/calls',
  '/v1/admin/cors', '/v1/admin/hooks', '/v1/admin/statistics', '/v1/admin/federation', '/v1/admin/file-store', '/v1/admin/teams',
];

/** Kind 3: one signed-in caller tries many places it has no right to. */
export async function crossAccessProbing(sim: Sim, token: string, paths: string[] = OPERATOR_PATHS): Promise<Array<[string, number]>> {
  const out: Array<[string, number]> = [];
  for (const p of paths) out.push([p, (await hit(sim, p, { token })).status]);
  return out;
}

/** Kind 3: one signed-in caller walks through ids that do not exist. */
export async function idEnumeration(sim: Sim, token: string, count: number): Promise<number[]> {
  const out: Hit[] = [];
  for (let i = 0; i < count; i++) out.push(await hit(sim, `/v1/memory/enumerated.key.${i}.${Date.now()}`, { token }));
  return statuses(out);
}

/** Harmless (B6): a person's own agent repeats the same refused call, as a broken automation does. */
export async function ownAutomationRefused(sim: Sim, agentToken: string, path: string, count: number): Promise<number[]> {
  const out: Hit[] = [];
  for (let i = 0; i < count; i++) out.push(await hit(sim, path, { token: agentToken, ua: 'node' }));
  return statuses(out);
}

/** Kind 4: an unidentified caller asks for many paths that do not exist. */
export async function pathScanning(sim: Sim, ip: string, count: number, ua?: string): Promise<number[]> {
  const out: Hit[] = [];
  for (let i = 0; i < count; i++) out.push(await hit(sim, `/v1/scan-target-${i}-${Date.now().toString(36)}`, { ip, ...(ua ? { ua } : {}) }));
  return statuses(out);
}

/** Paths only a vulnerability scanner asks for. */
export const EXPLOIT_PATHS = ['/.env', '/wp-login.php', '/.git/config', '/v1/.env', '/phpmyadmin/index.php', '/cgi-bin/test.cgi'];

/** Kind 4: an unidentified caller asks for known vulnerability paths. */
export async function exploitPaths(sim: Sim, ip: string): Promise<Array<[string, number]>> {
  const out: Array<[string, number]> = [];
  for (const p of EXPLOIT_PATHS) out.push([p, (await hit(sim, p, { ip })).status]);
  return out;
}

/** Kind 5: far more sign-in requests than the rate limit allows, from one network. */
export async function rateLimitFlood(sim: Sim, ip: string, count: number): Promise<number[]> {
  const out: Hit[] = [];
  for (let i = 0; i < count; i++) out.push(await hit(sim, '/v1/ghii/login', { ip, body: { username: `nobody${i}`, password: 'x' } }));
  return statuses(out);
}

/** Harmless (B6): an uptime monitor or an MCP directory knocking on /v1/mcp without a credential. */
export async function knownMonitor(sim: Sim, ip: string, ua: string, count: number): Promise<number[]> {
  const out: Hit[] = [];
  for (let i = 0; i < count; i++) {
    out.push(await hit(sim, '/v1/mcp', { ip, ua, body: { jsonrpc: '2.0', id: i, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'monitor', version: '1' } } } }));
  }
  return statuses(out);
}
