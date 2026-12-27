/**
 * @file test/unit/auth-audit-own-file.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The refusal log writes to and renames a refusal log only (services/security/auth-audit.ts). Its
 *   path is a setting, so it can name any file of the host:
 *   - a file that holds something else gets no line and is not renamed, whatever the size limit;
 *   - a full log does not take the place of another file at `<path>.1`;
 *   - the status says why, for the Security page, and the other file's text is not shown there;
 *   - a new file, an empty one, a log an earlier start wrote and its rotation work as before.
 * @usage cd aimeat && pnpm exec vitest run test/unit/auth-audit-own-file.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 50, F-9ba4f4fe37).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { authLogStatus, configureAuthAuditForTest, readRecentAuthFailures, recordAuthFailure } from '../../src/services/security/auth-audit.js';

let dir: string;
let file: string;
const refuse = (n = 1): void => {
  for (let i = 0; i < n; i++) {
    recordAuthFailure(
      { method: 'GET', path: '/v1/memory', ip: '192.0.2.7', host: 'node.example', userAgent: 'test', hasCookie: false },
      { status: 401, code: 'AUTH_REQUIRED', reason: `attempt ${i}` },
    );
  }
};
const linesOf = (path: string): number => readFileSync(path, 'utf8').split('\n').filter(Boolean).length;

beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'aimeat-refusal-log-')); file = join(dir, 'refusals.log'); });
afterEach(() => { configureAuthAuditForTest('', 0); rmSync(dir, { recursive: true, force: true }); });

describe('a path that names another file', () => {
  it.each([
    ['a settings file', 'AIMEAT_NODE_ID=alpha\nAIMEAT_PORT=40050\n'],
    ['a JSON lines file of another program', '{"ts":"2026-12-01T10:00:00.000Z","level":"info","msg":"started"}\n'],
    ['one short word', 'x'],
  ])('%s keeps its name and its content', (_what, text) => {
    writeFileSync(file, text);
    configureAuthAuditForTest(file, 1);
    refuse(3);
    expect(readdirSync(dir)).toEqual(['refusals.log']);
    expect(readFileSync(file, 'utf8')).toBe(text);
    expect(authLogStatus()).toMatchObject({ enabled: true, path: file, not_written: 'not_a_refusal_log' });
    expect(readRecentAuthFailures(10)).toEqual({ enabled: true, items: [] });
  });

  it('a folder is not renamed', () => {
    mkdirSync(file);
    writeFileSync(join(file, 'inside'), 'kept');
    configureAuthAuditForTest(file, 1);
    refuse();
    expect(readdirSync(dir)).toEqual(['refusals.log']);
    expect(authLogStatus().not_written).toBe('not_a_refusal_log');
  });

  it('a full log does not replace another file at the older name', () => {
    configureAuthAuditForTest(file, 1024 * 1024);
    refuse();
    writeFileSync(`${file}.1`, 'somebody else\'s file');
    configureAuthAuditForTest(file, 1);
    refuse(2);
    expect(readFileSync(`${file}.1`, 'utf8')).toBe('somebody else\'s file');
    expect(linesOf(file)).toBe(1);
    expect(authLogStatus().not_written).toBe('older_file_not_a_refusal_log');
    // The log itself is still read.
    expect(readRecentAuthFailures(10).items).toHaveLength(1);
  });
});

describe('a path that names a refusal log, or nothing', () => {
  it('a new file in a new folder, an empty file and an earlier log take the lines', () => {
    const fresh = join(dir, 'logs', 'refusals.log');
    configureAuthAuditForTest(fresh, 1024 * 1024);
    refuse(2);
    expect(linesOf(fresh)).toBe(2);
    writeFileSync(file, '');
    configureAuthAuditForTest(file, 1024 * 1024);
    refuse();
    // The next start of the node finds the log it wrote.
    configureAuthAuditForTest(file, 1024 * 1024);
    refuse();
    expect(linesOf(file)).toBe(2);
    expect(authLogStatus().not_written).toBeNull();
  });

  it('a log a version of August 2026 wrote is still one, and rotates over its older half', () => {
    const old = '{"ts":"2026-08-18T09:00:00.000Z","status":401,"code":"AUTH_REQUIRED","reason":"no credential","method":"GET","path":"/v1/x","ip":"::1","host":"h","ua":"","credential":"none","credential_digest":""}\n';
    writeFileSync(file, old);
    writeFileSync(`${file}.1`, old);
    configureAuthAuditForTest(file, 10);
    refuse();
    expect(readFileSync(`${file}.1`, 'utf8')).toBe(old);
    expect(linesOf(file)).toBe(1);
    expect(readRecentAuthFailures(10).items).toHaveLength(2);
    expect(existsSync(`${file}.2`)).toBe(false);
  });
});
