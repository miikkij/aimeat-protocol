/**
 * @file test/helpers/federation-processes.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Starts an AIMEAT node as a process of its own, with a database of its own, the way a
 *   node runs in production, for the suites that prove federation end to end between real nodes.
 *
 *   WHY A PROCESS AND NOT IN-PROCESS. Nodes booted inside the test process share module-level state:
 *   the session signing key (test/helpers/boot-node.ts re-mints tokens for it), the usage buffer,
 *   the hooks storage hands membership changes to, the timers. A defect that depends on what one node
 *   holds and another does not can pass there. Here each node is its own `node src/index.ts start`
 *   (or the build, test/helpers/node-entry.ts) with its own port, node id, admin password and
 *   database (test/helpers/own-node-db.ts, the run's backend), and the nodes reach each other only
 *   over HTTP.
 * @structure NodeProcess · startNodeProcess(opts) · stopNodeProcess(node) · restartNodeProcess(node)
 * @usage
 *   const h = await startNodeProcess({ port: suitePort(31500, BASE), nodeId: 'aimeat-home-x', env: { AIMEAT_FEDERATION_AUTH_POLICY: 'all_peers' } });
 *   await stopNodeProcess(h);
 * @version-history
 *   v1.1.0 — 2026-12-15 — restartNodeProcess: the same node again on its own database, for a suite that
 *     proves what happens while a node is down (federation phase 5.4).
 *   v1.0.0 — 2026-12-14 — Initial (federation phases 1 to 3 proven end to end).
 */
import { randomBytes } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { nodeEntryArgs } from './node-entry.js';
import { ownNodeDb, type OwnNodeDb } from './own-node-db.js';
import { waitForServer } from './wait-for-server.js';
import { setupOperator } from './owner-login.js';

export interface NodeProcess {
  child: ChildProcess;
  nodeId: string;
  baseUrl: string;
  adminPw: string;
  db: OwnNodeDb;
  operator: { name: string; token: string };
  json: (path: string, opts?: RequestInit) => Promise<{ status: number; body: any }>;
  /** Starts the process again with the same port, environment and database. */
  respawn: () => ChildProcess;
}

/** Start one node, wait until it answers, and set up its first operator. */
export async function startNodeProcess(opts: {
  port: number; nodeId: string; operatorName: string; env?: Record<string, string>;
}): Promise<NodeProcess> {
  const adminPw = randomBytes(16).toString('base64url');
  const baseUrl = `http://localhost:${opts.port}`;
  const db = await ownNodeDb(`fedproc-${opts.nodeId}`);
  const env = {
    ...process.env, ...db.env,
    AIMEAT_PORT: String(opts.port), AIMEAT_BASE_URL: baseUrl, AIMEAT_NODE_ID: opts.nodeId,
    AIMEAT_ADMIN_PASSWORD: adminPw, AIMEAT_DEV_MODE: 'true', AIMEAT_TEST_MODE: 'true',
    // A suite makes far more calls than a person would; one 429 hides every assertion after it.
    AIMEAT_RL_GLOBAL: '100000', AIMEAT_RL_AUTH: '10000', AIMEAT_RL_MEMORY: '10000', AIMEAT_RL_WORK: '10000', AIMEAT_RL_GHII: '10000',
    AIMEAT_REGISTRATION_RATE_LIMIT_MAX: '10000',
    ...(opts.env ?? {}),
  };
  const respawn = () => spawn('node', [...nodeEntryArgs(), 'start', ...db.args], { env: env as NodeJS.ProcessEnv, stdio: ['ignore', 'pipe', 'pipe'], cwd: process.cwd() });
  const child = respawn();
  await waitForServer(child, baseUrl, { label: `node ${opts.nodeId}` });
  const json = async (path: string, o: RequestInit = {}) => {
    const res = await fetch(`${baseUrl}${path}`, { ...o, headers: { 'Content-Type': 'application/json', ...(o.headers ?? {}) } });
    const ct = res.headers.get('content-type') ?? '';
    const body = res.status === 204 ? null : ct.includes('json') ? await res.json() : { _raw: await res.text() };
    return { status: res.status, body };
  };
  const op = await setupOperator(baseUrl, adminPw, opts.operatorName);
  return { child, nodeId: opts.nodeId, baseUrl, adminPw, db, operator: { name: opts.operatorName, token: op.token }, json, respawn };
}

/** Stop the node and wait for its process to end. */
export async function stopNodeProcess(node: NodeProcess | undefined): Promise<void> {
  if (!node) return;
  const { child } = node;
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill('SIGTERM');
  const timer = setTimeout(() => child.kill('SIGKILL'), 10_000);
  await once(child, 'exit');
  clearTimeout(timer);
}

/**
 * Stop the node and start it again on its own database. Its sessions stay valid, because the session
 * key is derived from the node key the database holds.
 */
export async function restartNodeProcess(node: NodeProcess): Promise<void> {
  await stopNodeProcess(node);
  node.child = node.respawn();
  await waitForServer(node.child, node.baseUrl, { label: `node ${node.nodeId} again` });
}
