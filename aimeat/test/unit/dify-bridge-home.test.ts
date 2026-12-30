/**
 * @file test/unit/dify-bridge-home.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where the Dify bridge's enrolment script keeps the agent's token and key
 *   (tools/dify-bridge/src/connect-onboard.ts), run as a person runs it against a small server in this
 *   process: a new installation uses the user's own folder, one that has its folder where the script is
 *   run keeps it, and AIMEAT_DIFY_HOME is used as given. On Windows, where a file has no Unix mode, the
 *   script says when other accounts on the computer can read the folder, and says nothing otherwise.
 * @usage cd aimeat && pnpm exec vitest run test/unit/dify-bridge-home.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync, spawn } from 'node:child_process';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const SCRIPT = resolve(process.cwd(), 'tools/dify-bridge/src/connect-onboard.ts');
const TSX = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;
const TOKEN_FILE = 'dify@alice.token';
const root = mkdtempSync(join(tmpdir(), 'dify-bridge-home-'));
let server: http.Server;
let base = '';

/** The node as far as the script asks it: the request is approved at once, the onboarding steps answer ok. */
beforeAll(async () => {
  server = http.createServer((req, res) => {
    req.resume();
    const body = req.url === '/v1/agents/device-authorize'
      ? { data: { device_code: 'd', user_code: 'CODE', verification_uri: `${base}/approve` } }
      : req.url === '/v1/agents/device-token' ? { access_token: 'stored-token', gaii: 'dify#alice@unit', privateKey: 'stored-key', scopes: [] } : { data: {} };
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  });
  await new Promise<void>(r => { server.listen(0, '127.0.0.1', () => r()); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise<void>(r => { server.close(() => r()); });
  rmSync(root, { recursive: true, force: true });
});

let runs = 0;
/** A working folder and a user's own folder of this run, both empty. */
function places(): { cwd: string; user: string } {
  const at = join(root, `run-${runs++}`);
  const [cwd, user] = [join(at, 'work'), join(at, 'user')];
  mkdirSync(cwd, { recursive: true });
  mkdirSync(user);
  return { cwd, user };
}

function enrol(p: { cwd: string; user: string }, env: Record<string, string> = {}): Promise<{ code: number | null; out: string }> {
  return new Promise(done => {
    const child = spawn(process.execPath, ['--import', TSX, SCRIPT], {
      cwd: p.cwd, stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, AIMEAT_DIFY_HOME: undefined, HOME: p.user, USERPROFILE: p.user, OWNER: 'alice', AGENT_NAME: 'dify', AIMEAT_BASE_URL: base, ...env } as NodeJS.ProcessEnv,
    });
    let out = '';
    for (const s of [child.stdout, child.stderr]) s.on('data', (d: Buffer) => { out += d.toString(); });
    child.once('close', code => done({ code, out }));
  });
}
const tokenIn = (folder: string): string | null => (existsSync(join(folder, TOKEN_FILE)) ? readFileSync(join(folder, TOKEN_FILE), 'utf-8') : null);

describe('where the Dify bridge keeps the token and the key', () => {
  it('FAILURE: a new installation keeps them in the user\'s own folder, not in the folder it was run in', async () => {
    const p = places();
    const r = await enrol(p);
    expect(r.code, r.out).toBe(0);
    expect(tokenIn(join(p.user, '.aimeat-dify'))).toBe('stored-token');
    expect(existsSync(join(p.cwd, '.aimeat-dify'))).toBe(false);
    expect(r.out).toContain(join(p.user, '.aimeat-dify'));
  }, 60_000);

  it('USE KEPT: an installation that has its folder where it is run keeps it', async () => {
    const p = places();
    const old = join(p.cwd, '.aimeat-dify');
    mkdirSync(old);
    writeFileSync(join(old, TOKEN_FILE), 'the-old-token');
    const r = await enrol(p);
    expect(r.code, r.out).toBe(0);
    expect(tokenIn(old)).toBe('stored-token');
    expect(existsSync(join(p.user, '.aimeat-dify'))).toBe(false);
  }, 60_000);

  it('USE KEPT: AIMEAT_DIFY_HOME names the folder', async () => {
    const p = places();
    const named = join(p.cwd, 'elsewhere');
    expect((await enrol(p, { AIMEAT_DIFY_HOME: named })).code).toBe(0);
    expect(tokenIn(named)).toBe('stored-token');
  }, 60_000);
});

describe.runIf(process.platform === 'win32')('a folder other accounts on the computer can read (Windows)', () => {
  const icacls = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'icacls.exe');
  const everyone = '*S-1-1-0';

  it('FAILURE: the script says who can read it and the command that makes it private', async () => {
    const p = places();
    const open = join(p.cwd, 'open');
    mkdirSync(open);
    execFileSync(icacls, [open, '/grant', `${everyone}:(OI)(CI)R`], { stdio: 'ignore' });
    const r = await enrol(p, { AIMEAT_DIFY_HOME: open });
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain('Everyone');
    expect(r.out).toContain(`icacls "${open}"`);
    expect(r.out.split('Everyone').length, 'said once').toBe(2);
    // The warning stops nothing: the token is stored.
    expect(tokenIn(open)).toBe('stored-token');
  }, 60_000);

  it('USE KEPT: a private folder gets no warning', async () => {
    const p = places();
    const closed = join(p.cwd, 'closed');
    mkdirSync(closed);
    execFileSync(icacls, [closed, '/inheritance:r', '/grant:r', `${process.env.USERDOMAIN}\\${process.env.USERNAME}:(OI)(CI)F`], { stdio: 'ignore' });
    const r = await enrol(p, { AIMEAT_DIFY_HOME: closed });
    expect(r.code, r.out).toBe(0);
    expect(r.out).not.toContain('icacls');
  }, 60_000);
});
