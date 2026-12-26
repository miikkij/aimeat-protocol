/**
 * @file test/unit/connect-command-adoption-ctime.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The once-only adoption of the commands an install already had (command-trust.ts
 *   adoptExistingCommands) reads a config file's age from the latest of its ctime, mtime and birth
 *   time, not from mtime alone (security review U7, decision item 2; F-df4db3d1d1).
 *
 *   An archive tool (tar, zip) and `touch` keep or set a file's mtime, so a folder unpacked after the
 *   update could carry config files that look older than the cut-off, and their runner was adopted
 *   with no question. ctime is the time the file arrived on this machine, and no archive tool sets it.
 *   A test cannot set ctime either, so the file-time reader is injectable; the first case uses the
 *   real file times.
 * @usage cd aimeat && pnpm exec vitest run test/unit/connect-command-adoption-ctime.test.ts
 * @version-history
 *   v1.0.0 -- 2026-12-26 -- Initial (security review U7, decision item 2; F-df4db3d1d1).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stringify } from 'yaml';
import * as trust from '../../src/cli/connect/command-trust.js';

const RUNNER = { command: 'node', args: ['./marker.js'] };
const at = (iso: string) => Date.parse(iso);
/** Before the cut-off of every case: an install from before the release that keeps a record. */
const OLD = '2026-10-01T00:00:00.000Z';
const CUTOFF = '2026-10-15T00:00:00.000Z';

let sandbox = '';
let home = '';
let env: NodeJS.ProcessEnv;
let cfg = '';

beforeEach(() => {
  sandbox = mkdtempSync(join(tmpdir(), 'aimeat-adopt-ctime-'));
  home = join(sandbox, '.aimeat');
  env = { ...process.env, AIMEAT_COMMAND_TRUST_FILE: join(sandbox, 'trust', 'trusted-commands.json') };
  mkdirSync(join(sandbox, 'trust'), { recursive: true });
  // This machine's first start after the update was later than every file time below.
  writeFileSync(env.AIMEAT_COMMAND_TRUST_FILE!, JSON.stringify({ firstRunAt: '2026-12-01T00:00:00.000Z', hashes: {} }));
  mkdirSync(join(home, 'agents', 'assistant'), { recursive: true });
  cfg = join(home, 'agents', 'assistant', 'config.yaml');
  writeFileSync(cfg, stringify({ node_url: 'https://aimeat.io', runner: RUNNER }));
  // The mtime an archive keeps: older than the cut-off.
  utimesSync(cfg, new Date(OLD), new Date(OLD));
});

afterEach(() => {
  (trust as { useFileTimesReader?: (r: null) => void }).useFileTimesReader?.(null);
  rmSync(sandbox, { recursive: true, force: true });
});

const held = () => trust.heldBackCommands({ runner: RUNNER }, home, env, home).held;
type Times = { ctimeMs: number; mtimeMs: number; birthtimeMs?: number };
const adopt = (stat?: (p: string) => Times) =>
  (trust.adoptExistingCommands as (...a: unknown[]) => void)(home, env, home, CUTOFF, stat);

describe('the adoption reads ctime and birth time beside mtime', () => {
  it('a file unpacked now with an old mtime is not adopted: its real ctime is now', () => {
    adopt();
    expect(held()).not.toBeNull();
  });

  it('an old mtime with a new ctime is not adopted', () => {
    adopt(() => ({ ctimeMs: at('2026-12-20T00:00:00.000Z'), mtimeMs: at(OLD), birthtimeMs: at(OLD) }));
    expect(held()).not.toBeNull();
  });

  it('an old mtime and ctime with a new birth time is not adopted', () => {
    adopt(() => ({ ctimeMs: at(OLD), mtimeMs: at(OLD), birthtimeMs: at('2026-12-20T00:00:00.000Z') }));
    expect(held()).not.toBeNull();
  });

  it('kept: a file whose times are all older than the cut-off is adopted, as an existing install\'s is', () => {
    adopt(() => ({ ctimeMs: at(OLD), mtimeMs: at(OLD), birthtimeMs: 0 }));
    expect(held()).toBeNull();
  });

  it('kept: the start reads the reader a test sets, so an existing install keeps running what it ran', async () => {
    mkdirSync(join(home, 'tokens'), { recursive: true });
    const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
    writeFileSync(join(home, 'tokens', 'assistant@me.token'), `${b64({ alg: 'none' })}.${b64({ sub: 'assistant#me@aimeat-test' })}.x`);
    const saved = { home: process.env.AIMEAT_HOME, trust: process.env.AIMEAT_COMMAND_TRUST_FILE };
    process.env.AIMEAT_HOME = home;
    process.env.AIMEAT_COMMAND_TRUST_FILE = env.AIMEAT_COMMAND_TRUST_FILE;
    try {
      trust.useFileTimesReader(() => ({ ctimeMs: at(OLD), mtimeMs: at(OLD), birthtimeMs: 0 }));
      const { loadAllAgents } = await import('../../src/cli/connect/config.js');
      const [a] = await loadAllAgents();
      expect(a!.heldCommands ?? null).toBeNull();
      expect(a!.config.runner).toEqual(RUNNER);
    } finally {
      if (saved.home === undefined) delete process.env.AIMEAT_HOME; else process.env.AIMEAT_HOME = saved.home;
      if (saved.trust === undefined) delete process.env.AIMEAT_COMMAND_TRUST_FILE; else process.env.AIMEAT_COMMAND_TRUST_FILE = saved.trust;
    }
  });
});
