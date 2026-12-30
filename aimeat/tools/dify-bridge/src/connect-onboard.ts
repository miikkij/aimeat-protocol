/**
 * @file connect-onboard.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One-time setup for using AIMEAT from Dify (Direction 1). Registers a named
 *   agent via device authorization (RFC 8628), waits for the OWNER to approve it in the
 *   AIMEAT profile (Agents tab), then runs the full Hello Integration onboarding to
 *   "completed" and prints the agent token to paste into Dify's Custom Tool auth.
 *   Every call here was verified against the AIMEAT reference node.
 * @structure main() drives: device-authorize -> poll device-token -> onboarding steps -> print token.
 * @usage
 *   AIMEAT_BASE_URL=http://127.0.0.1:40050 OWNER=happyadmin AGENT_NAME=dify \
 *   pnpm exec node --import tsx tools/dify-bridge/src/connect-onboard.ts
 *   The token and the agent's private key of the approval are kept in AIMEAT_DIFY_HOME as
 *   <agent>@<owner>.token and .key at 0600. Default: .aimeat-dify in the user's own folder, or the one
 *   in the working folder when an installation has it there. Windows has no file modes, so there the
 *   script says when other accounts can read the folder. A later run signs its device
 *   request with that key (`proof`), so the owner sees the agent coming back and not a new device
 *   taking it over (src/services/sign-in/device-return-proof.ts). No stored token is sent with the device
 *   request: the node refuses a dead one. Beside them, <agent>@<owner>.node records the origin of the
 *   node that gave the key and that node's id; the key signs only toward that origin.
 * @version-history
 *   v1.2.0 - 2026-12-30 - A new installation keeps the token and the key in the user's own folder, and on
 *     Windows the script says when other accounts on the computer can read the folder and which command
 *     makes it private. An installation with its folder in the working folder keeps it.
 *   v1.1.2 - 2026-11-01 - The key is kept with the origin and the id of the node that gave it, and
 *     signs a return proof only toward that origin, over the stored id. Run against another address
 *     with the same folder and names, the device request goes without a proof and the run says which
 *     node holds those names; the node id came from the contacted server, so any server could get a
 *     proof another node accepts (secaudit2026oct31w2 round 11,
 *     returnProof-signs-held-key-for-contacted-server-node-id). A key kept before this change has no
 *     record and signs toward the address it is run with, as before, until its next approval.
 *   v1.1.1 - 2026-10-27 - The reconnect proof is the v2 text, which names the node's id from GET
 *     /.well-known/aimeat (secaudit2026oct26, return-proof-unbound-to-node-and-request).
 *   v1.1.0 - 2026-10-26 - Keep the token and the agent's key, and sign a reconnect with the key
 *     (secaudit2026oct22, unbound-reapproval-of-existing-agent).
 *   v1.0.0 - 2026-06-05 - Initial (Dify integration prototype).
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { sign } from '../../../src/auth/keypair.js';
import { windowsFolderReaders } from '../../../src/cli/connect/home-access.js';
import { returnProofMessageV2 } from '../../../src/services/sign-in/device-return-proof.js';

const env = (k: string, d = ''): string => process.env[k] ?? d;
const BASE = env('AIMEAT_BASE_URL', 'http://127.0.0.1:40050').replace(/\/+$/, '');
const OWNER = env('OWNER');
const AGENT = env('AGENT_NAME', 'dify');
const PLATFORM = env('PLATFORM', 'dify');
const POLL_TIMEOUT_SEC = parseInt(env('POLL_TIMEOUT_SEC', '600'), 10);
const FOLDER = '.aimeat-dify';
// An installation that has its folder where the script is run keeps it; a new one uses the user's own
// folder, which other accounts on the computer do not read.
const HOME = env('AIMEAT_DIFY_HOME') || (existsSync(join(process.cwd(), FOLDER)) ? join(process.cwd(), FOLDER) : join(homedir(), FOLDER));
const keyFile = () => join(HOME, `${AGENT}@${OWNER}.key`);
const tokenFile = () => join(HOME, `${AGENT}@${OWNER}.token`);
const nodeFile = () => join(HOME, `${AGENT}@${OWNER}.node`);

/** The origin (scheme, host, port) of a node address, or '' when it does not parse. */
const originOf = (url: string): string => (URL.canParse(url) ? new URL(url).origin : '');

/** The node the kept key belongs to, as recorded at its approval; null for a key kept before the record existed. */
function heldNode(): { origin: string; node_id: string } | null {
  if (!existsSync(nodeFile())) return null;
  try {
    const rec = JSON.parse(readFileSync(nodeFile(), 'utf-8')) as { origin?: unknown; node_id?: unknown };
    return { origin: typeof rec.origin === 'string' ? rec.origin : '', node_id: typeof rec.node_id === 'string' ? rec.node_id : '' };
  } catch {
    // An unreadable record still says the key belongs to some node: sign toward none.
    return { origin: '', node_id: '' };
  }
}

/** A file only its owner reads (0600), in a folder only its owner opens (0700). */
function writePrivate(path: string, text: string): void {
  mkdirSync(HOME, { recursive: true, mode: 0o700 });
  writeFileSync(path, text, { encoding: 'utf-8', mode: 0o600 });
  chmodSync(path, 0o600);
}

let warned = false;
/** Say once when other accounts on this Windows computer can read the folder: the modes above are Unix
 *  modes and Windows ignores them. The run goes on. */
function warnIfOthersRead(): void {
  const found = warned || !existsSync(HOME) ? null : windowsFolderReaders(HOME);
  if (!found) return;
  warned = true;
  console.warn(`  Other accounts on this computer can read ${HOME}: ${found.readers}. It holds the token and the key of `
    + `"${AGENT}", and anyone who can read them can act as that agent. To make the folder private, run: ${found.command}`);
}

/** The proof that this run is the agent coming back, signed with the key its last approval gave it. */
async function returnProof(): Promise<{ signed_at: string; signature: string } | undefined> {
  if (!existsSync(keyFile())) return undefined;
  const key = readFileSync(keyFile(), 'utf-8').trim();
  if (!key) return undefined;
  // The key signs only toward the node that gave it, over that node's stored id: an id read from
  // the server this run contacts is whatever that server reports (secaudit2026oct31w2 round 11).
  const held = heldNode();
  if (held && (!held.origin || held.origin !== originOf(BASE))) {
    console.warn(`  This folder holds the agent "${AGENT}" of ${OWNER} for ${held.origin || 'another node'}. Its key signs a return proof `
      + `only toward that node, so this request to ${BASE} goes without one. Approving it replaces what this folder holds for `
      + `${held.origin || 'that node'}. To keep both, set AIMEAT_DIFY_HOME to another folder or use another AGENT_NAME.`);
    return undefined;
  }
  // The v2 text names the node, so the proof verifies on this node only (secaudit2026oct26). A key
  // kept before the record existed reads the id from the node it is run against, as before.
  let nodeId = held?.node_id ?? '';
  if (!nodeId) {
    try {
      const res = await fetch(`${BASE}/.well-known/aimeat`, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(10_000) });
      nodeId = String(((await res.json()) as { data?: { node_id?: unknown } }).data?.node_id ?? '');
    } catch (e) {
      console.warn(`  The node did not say its id (${(e as Error).message}); connecting without proof that this is the same agent.`);
      return undefined;
    }
  }
  if (!nodeId) return undefined;
  const signedAt = new Date().toISOString();
  try {
    return { signed_at: signedAt, signature: await sign(key, returnProofMessageV2(nodeId, OWNER, AGENT, signedAt)) };
  } catch (e) {
    console.warn(`  The key in ${keyFile()} could not sign (${(e as Error).message}); connecting without proof that this is the same agent.`);
    return undefined;
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function call(method: string, path: string, body?: unknown, token?: string): Promise<{ status: number; json: any }> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const resp = await fetch(`${BASE}${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  let json: unknown = null;
  try { json = await resp.json(); } catch { /* no body */ }
  return { status: resp.status, json };
}

async function main(): Promise<void> {
  if (!OWNER) { console.error('ERROR: OWNER is required (the AIMEAT owner username).'); process.exit(1); }

  // 1) Agent connect — device authorization
  warnIfOthersRead();
  console.log(`\n[1/3] Registering agent "${AGENT}" for owner "${OWNER}" via device authorization...`);
  const proof = await returnProof();
  const da = await call('POST', '/v1/agents/device-authorize', {
    agent_name: AGENT, display_name: 'Dify', description: 'Dify workflow runtime', owner: OWNER, mode: 'task-runner',
    ...(proof ? { proof } : {}),
  });
  if (da.status !== 200) { console.error('device-authorize failed:', da.json?.error ?? da.json); process.exit(1); }
  const { device_code, user_code, verification_uri_complete, verification_uri } = da.json.data;
  console.log('\n  ┌────────────────────────────────────────────────────────────┐');
  console.log('  │  ACTION REQUIRED — approve this agent in AIMEAT             │');
  console.log('  └────────────────────────────────────────────────────────────┘');
  console.log(`  Code: ${user_code}`);
  console.log(`  Open: ${verification_uri_complete ?? verification_uri}`);
  console.log('  (Log in as the owner, go to Profile -> Agents, approve the request.)\n');

  // 2) Poll for approval
  console.log('[2/3] Waiting for owner approval...');
  const deadline = Date.now() + POLL_TIMEOUT_SEC * 1000;
  let token = '', gaii = '';
  while (Date.now() < deadline) {
    await sleep(5000);
    const tk = await call('POST', '/v1/agents/device-token', {
      device_code, grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
    });
    if (tk.status === 200 && tk.json?.access_token) {
      token = tk.json.access_token; gaii = tk.json.gaii;
      writePrivate(tokenFile(), token);
      if (typeof tk.json.privateKey === 'string' && tk.json.privateKey) {
        writePrivate(keyFile(), tk.json.privateKey);
        // The node that gave the key: its origin, and the id it sends with the key (keep_your_key).
        const givenId = tk.json.next_steps?.keep_your_key?.node_id;
        writePrivate(nodeFile(), JSON.stringify({ origin: originOf(BASE), node_id: typeof givenId === 'string' ? givenId : '' }));
      }
      console.log(`  Approved. GAII = ${gaii}`);
      console.log(`  Scopes = ${(tk.json.scopes ?? []).join(', ')}`);
      console.log(`  The token and the agent's key are kept in ${HOME}`);
      warnIfOthersRead();
      break;
    }
    const err = tk.json?.error;
    if (err === 'access_denied') { console.error('  Owner denied the request.'); process.exit(1); }
    if (err === 'expired_token') { console.error('  Request expired before approval.'); process.exit(1); }
    process.stdout.write('.');
  }
  if (!token) { console.error('\n  Timed out waiting for approval.'); process.exit(1); }

  // 3) Hello Integration onboarding
  console.log('\n[3/3] Running Hello Integration onboarding...');
  const log = (label: string, r: { status: number; json: any }) =>
    console.log(`  ${label}: ${r.status}${r.status >= 400 ? ' ' + JSON.stringify(r.json?.error ?? r.json) : ''}`);

  log('identify_platform', await call('POST', `/v1/agents/${AGENT}/onboarding/step/identify_platform`, { platform: PLATFORM, platform_version: '1.x' }, token));
  log('install_skill', await call('POST', `/v1/agents/${AGENT}/onboarding/step/install_skill`, { version: '1.0.0', platform: PLATFORM }, token));
  log('report_capabilities', await call('PUT', `/v1/agents/${AGENT}/capabilities`, {
    technical: [{ name: 'aimeat-tools', type: 'mcp' }],
    domain: ['workflow-automation'], languages: ['en'],
  }, token));

  // test task: propose a todo, re-check (auto-activates), complete
  const ob = await call('GET', `/v1/agents/${AGENT}/onboarding`, undefined, token);
  const testTaskId = ob.json?.data?.onboarding?.steps?.find((s: any) => s.id === 'accept_test_task')?.details?.testTaskId;
  if (testTaskId) {
    log('propose_todos', await call('POST', `/v1/agents/${AGENT}/tasks/${testTaskId}/propose-todos`, {
      todos: [{ title: 'Verify AIMEAT connectivity', description: 'Confirm the Dify runtime can reach AIMEAT', environment: 'agent', verification: 'memory write/read succeeded' }],
    }, token));
    await call('GET', `/v1/agents/${AGENT}/onboarding`, undefined, token); // flips queued->active
    log('complete_test_task', await call('POST', `/v1/agents/${AGENT}/tasks/${testTaskId}/complete`, { message: 'Connectivity verified' }, token));
  }
  log('publish_config', await call('POST', '/v1/memory', {
    key: `agents.config.${AGENT}.connector`,
    value: { runtime: PLATFORM, transport: 'http-rest', notes: 'Dify workflow calling AIMEAT via HTTP node / custom tool' },
    visibility: 'owner',
  }, token));

  const fin = await call('GET', `/v1/agents/${AGENT}/onboarding`, undefined, token);
  console.log(`\n  Onboarding status: ${fin.json?.data?.onboarding?.status}`);

  // Output
  console.log('\n========================= DONE =========================');
  console.log(`GAII : ${gaii}`);
  console.log(`TOKEN: ${token}`);
  console.log('\nPaste TOKEN into Dify: Tools -> Custom -> (your AIMEAT tool) -> Authorization method');
  console.log('  = Header, Bearer, Key "Authorization", Value = the RAW TOKEN above');
  console.log('  (do NOT prefix with "Bearer " -- Dify adds it in Bearer mode).');
  console.log('Note: agent JWTs expire; for a long-lived credential create a PAT in');
  console.log('AIMEAT Profile -> Access and use that instead.');
  console.log('========================================================\n');
}

main().catch((e) => { console.error('ERROR:', (e as Error).message); process.exit(1); });
