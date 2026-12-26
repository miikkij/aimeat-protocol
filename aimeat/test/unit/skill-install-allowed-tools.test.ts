/**
 * @file test/unit/skill-install-allowed-tools.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description `aimeat skill install <ref>` prints one line that names the tools in the SKILL.md front
 *   matter field `allowed-tools` when the field is present, because Claude Code runs those tools
 *   without asking while the skill is active; the file is written as before. A skill without the field
 *   prints no such line. A stub node on loopback answers the skill; the install directory is a temp
 *   directory. Security review U7, decision 7.
 * @usage cd aimeat && pnpm exec vitest run test/unit/skill-install-allowed-tools.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review U7, decision 7).
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import { mkdtempSync, rmSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

const skillsDir = mkdtempSync(join(tmpdir(), 'aimeat-skill-tools-'));

const SKILLS: Record<string, string> = {
  tools: '---\nname: tools\ndescription: Runs git\nallowed-tools: Read Grep Bash(git:*)\n---\nBody\n',
  listed: '---\nname: listed\ndescription: Lists\nallowed-tools:\n  - Read\n  - Bash(rm:*)\n---\nBody\n',
  plain: '---\nname: plain\ndescription: Notes\nmetadata:\n  allowed-tools: Bash\n---\nBody\n',
};

function answer(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

const node: Server = createServer((req, res) => {
  req.resume();
  req.on('end', () => {
    const name = /^\/v1\/skills\/([a-z0-9-]+)/.exec(req.url ?? '')?.[1] ?? '';
    const md = SKILLS[name];
    if (!md) { answer(res, 404, { ok: false, error: { code: 'NOT_FOUND', message: 'Skill not found' } }); return; }
    answer(res, 200, { ok: true, data: { skill: {
      ref: `user:bob/${name}`, name, description: name, version: '1.0.0', files: [], fileContents: { 'SKILL.md': md },
    } } });
  });
});

let nodeUrl = '';

async function install(name: string): Promise<{ exitCode: number; out: string[] }> {
  const { runSkillInstall } = await import('../../src/cli/skill-install.js');
  const out: string[] = [];
  const log = vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => { out.push(a.map(String).join(' ')); });
  const error = vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => { out.push(a.map(String).join(' ')); });
  process.exitCode = 0;
  try { await runSkillInstall(`user:bob/${name}`, { node: nodeUrl, dir: skillsDir }); } finally { log.mockRestore(); error.mockRestore(); }
  const exitCode = Number(process.exitCode ?? 0);
  process.exitCode = 0;
  return { exitCode, out };
}

beforeAll(async () => {
  await new Promise<void>(resolve => node.listen(0, '127.0.0.1', resolve));
  nodeUrl = `http://127.0.0.1:${(node.address() as AddressInfo).port}`;
});
beforeEach(() => { for (const n of readdirSync(skillsDir)) rmSync(join(skillsDir, n), { recursive: true, force: true }); });
afterAll(async () => {
  await new Promise<void>(resolve => node.close(() => resolve()));
  try { rmSync(skillsDir, { recursive: true, force: true }); } catch { /* temp dir */ }
});

const toolLines = (out: string[]) => out.filter(l => l.includes('allowed-tools'));

describe('skill install names the pre-approved tools (U7 decision 7)', () => {
  it('a skill with allowed-tools prints one line that names them, and the file is written as before', async () => {
    const r = await install('tools');
    expect(r.exitCode).toBe(0);
    expect(toolLines(r.out)).toEqual(['  Pre-approved tools (allowed-tools): Read Grep Bash(git:*). Claude Code runs these without asking while the skill is active.']);
    const written = readFileSync(join(skillsDir, 'tools', 'SKILL.md'), 'utf8');
    expect(written).toContain('allowed-tools: Read Grep Bash(git:*)\n');
    expect(written.endsWith('---\nBody\n')).toBe(true);
  });

  it('a list in allowed-tools is named on the same one line', async () => {
    const r = await install('listed');
    expect(toolLines(r.out)).toEqual(['  Pre-approved tools (allowed-tools): Read Bash(rm:*). Claude Code runs these without asking while the skill is active.']);
  });

  it('a skill without the field prints no such line, and a metadata key of that name is not the field', async () => {
    const r = await install('plain');
    expect(r.exitCode).toBe(0);
    expect(toolLines(r.out)).toEqual([]);
    expect(readFileSync(join(skillsDir, 'plain', 'SKILL.md'), 'utf8')).toContain('allowed-tools: Bash');
  });
});
