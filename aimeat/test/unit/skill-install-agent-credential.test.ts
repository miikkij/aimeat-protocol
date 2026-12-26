/**
 * @file test/unit/skill-install-agent-credential.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description `aimeat skill install <ref> --agent <name>` sends the agent's CURRENT credential: an
 *   agent that holds only a key mints one, and an agent with a bearer sends its bearer (secaudit
 *   2026-12 p74, coherence C2). A stub node on loopback mints on the key route and answers a skill
 *   only to a request that carries the right credential, as a skill only its owner may read does.
 *   The connector home and the install directory are temp directories.
 * @usage cd aimeat && pnpm exec vitest run test/unit/skill-install-agent-credential.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (secaudit 2026-12 p74, coherence C2).
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { stringify as yamlStringify } from 'yaml';

const home = mkdtempSync(join(tmpdir(), 'aimeat-skill-cred-'));
const skillsDir = mkdtempSync(join(tmpdir(), 'aimeat-skill-dir-'));
process.env.AIMEAT_HOME = home;

const NODE_ID = 'aimeat-test-001-a';
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
const BEARER = `${b64({ alg: 'EdDSA' })}.${b64({ sub: `writer#alice@${NODE_ID}`, exp: 4_102_444_800 })}.sig`;

const skillAuth: string[] = [];
/** The credentials the node accepts for alice's private skill: a minted token, or writer's bearer. */
const accepted = new Set<string>([`Bearer ${BEARER}`]);
let mints = 0;

function answer(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

const node: Server = createServer((req, res) => {
  req.resume();
  req.on('end', () => {
    if (req.url === '/v1/agents/v2/token') { mints++; const t = `minted-${mints}`; accepted.add(`Bearer ${t}`); answer(res, 200, { access_token: t, expires_in: 3600 }); return; }
    if (req.url?.startsWith('/v1/skills/notes')) {
      const auth = String(req.headers.authorization ?? '');
      skillAuth.push(auth);
      if (!accepted.has(auth)) { answer(res, 404, { ok: false, error: { code: 'NOT_FOUND', message: 'Skill not found' } }); return; }
      answer(res, 200, { ok: true, data: { skill: {
        ref: 'user:alice/notes', name: 'notes', description: 'Notes', version: '1.0.0', files: [],
        fileContents: { 'SKILL.md': '---\nname: notes\ndescription: Notes\n---\nBody\n' },
      } } });
      return;
    }
    answer(res, 200, { ok: true, data: {} });
  });
});

let nodeUrl = '';

async function install(agent: string): Promise<{ exitCode: number; err: string }> {
  vi.resetModules();
  const { runSkillInstall } = await import('../../src/cli/skill-install.js');
  const err: string[] = [];
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  const error = vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => { err.push(a.join(' ')); });
  process.exitCode = 0;
  try { await runSkillInstall('user:alice/notes', { agent, dir: skillsDir }); } finally { log.mockRestore(); error.mockRestore(); }
  const exitCode = Number(process.exitCode ?? 0);
  process.exitCode = 0;
  return { exitCode, err: err.join('\n') };
}

beforeAll(async () => {
  await new Promise<void>(resolve => node.listen(0, '127.0.0.1', resolve));
  nodeUrl = `http://127.0.0.1:${(node.address() as AddressInfo).port}`;
});

beforeEach(async () => {
  for (const d of [home, skillsDir]) for (const name of readdirSync(d)) rmSync(join(d, name), { recursive: true, force: true });
  skillAuth.length = 0;
  for (const agent of ['research', 'writer']) {
    mkdirSync(join(home, 'agents', 'alice', agent), { recursive: true });
    writeFileSync(join(home, 'agents', 'alice', agent, 'config.yaml'), yamlStringify({ node_url: nodeUrl }), 'utf-8');
  }
  // research holds only a key (an enrolled agent); writer holds a bearer.
  const { generateAgentKey } = await import('../../src/cli/connect/agent-key.js');
  const key = await generateAgentKey();
  mkdirSync(join(home, 'keys'), { recursive: true });
  writeFileSync(join(home, 'keys', 'research@alice.key'), JSON.stringify({ ...key, gaii: `research#alice@${NODE_ID}`, nodeId: NODE_ID }), 'utf-8');
  mkdirSync(join(home, 'tokens'), { recursive: true });
  writeFileSync(join(home, 'tokens', 'writer@alice.token'), BEARER, 'utf-8');
});

afterAll(async () => {
  await new Promise<void>(resolve => node.close(() => resolve()));
  delete process.env.AIMEAT_HOME;
  for (const d of [home, skillsDir]) { try { rmSync(d, { recursive: true, force: true }); } catch { /* temp dir */ } }
});

describe('skill install --agent sends a current credential (coherence C2)', () => {
  it('an agent that holds only a key mints a credential and installs the owner\'s skill', async () => {
    const r = await install('research');
    expect(skillAuth).toHaveLength(1);
    expect(skillAuth[0]).toMatch(/^Bearer minted-/);
    expect(r.exitCode).toBe(0);
    expect(existsSync(join(skillsDir, 'notes', 'SKILL.md'))).toBe(true);
  });

  it('use kept: an agent with a stored bearer sends that bearer, as before', async () => {
    const r = await install('writer');
    expect(skillAuth).toEqual([`Bearer ${BEARER}`]);
    expect(r.exitCode).toBe(0);
    expect(existsSync(join(skillsDir, 'notes', 'SKILL.md'))).toBe(true);
  });
});
