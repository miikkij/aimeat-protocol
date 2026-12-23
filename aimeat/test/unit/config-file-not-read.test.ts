/**
 * @file test/unit/config-file-not-read.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A config file whose settings are not in force is told, never passed over in silence:
 *   - a file named with --config that is missing or does not parse, and an aimeat.json in the working
 *     folder that does not parse, leave the node starting, with one error line that names the file and
 *     the place and quotes nothing from it, and one Security page entry that closes at a start that reads;
 *   - a file that reads starts the node with its settings, named or found.
 * @usage cd aimeat && pnpm exec vitest run test/unit/config-file-not-read.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 50, F-a16d8ed388).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { listSecurityIncidents } from '../../src/services/security-incident.js';
import { CONFIG_FILE_INCIDENT_TYPE, settleFileIncidentsAtStart } from '../../src/services/config/file-incidents.js';
import { logger } from '../../src/utils/logger.js';

const BROKEN = '{\n  "setup": { "admin_password": "never-shown-1" }\n  "site": {}\n}\n';
const before = { ...process.env };
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'aimeat-config-file-'));
  vi.spyOn(process, 'cwd').mockReturnValue(dir);
  vi.spyOn(console, 'log').mockImplementation(() => {});
  delete process.env.AIMEAT_OPERATOR_NAME;
});
afterEach(() => {
  vi.restoreAllMocks();
  for (const k of Object.keys(process.env)) if (!(k in before)) delete process.env[k];
  Object.assign(process.env, before);
  rmSync(dir, { recursive: true, force: true });
});
const file = (name: string, text: string): string => { writeFileSync(join(dir, name), text); return join(dir, name); };

/** Starts the node's settings and gives the error lines the start wrote about files. */
function said(args: { configPath?: string }): { lines: string[]; loaded: ReturnType<typeof loadConfig> } {
  const error = vi.spyOn(logger, 'error').mockImplementation(() => undefined as never);
  const loaded = loadConfig(args);
  const lines = error.mock.calls.map(c => String(c[0])).filter(l => l.includes('config file'));
  error.mockRestore();
  return { lines, loaded };
}
/** The one error line for a named file, after proof that the start went on without its settings. */
function line(configPath: string): string {
  const { lines, loaded } = said({ configPath });
  expect([lines.length, loaded.fileName, loaded.fileKeys]).toEqual([1, null, []]);
  expect(loaded.unreadFiles.map(f => f.path)).toEqual([configPath]);
  expect(lines[0]).toContain('uses the environment and its defaults instead');
  return lines[0];
}

const config = { nodeId: 'aimeat-test-001-config-file' } as AimeatConfig;
const entries = async (storage: Storage) =>
  (await listSecurityIncidents(storage, config)).items.filter(i => i.type === CONFIG_FILE_INCIDENT_TYPE);

describe('a file named with --config', () => {
  it('that is not there is told in one error line, and the start goes on', () => {
    const path = join(dir, 'nowhere.json');
    expect(line(path)).toContain(`The config file ${path} is not used: there is no such file`);
  });

  it('that does not parse is told with the place of the fault, and nothing from the file is quoted', () => {
    expect(line(file('broken.json', BROKEN))).toContain('it is not valid JSON (line 3 column');
    // A fault the parser gives no line for, where its own message quotes the file.
    const quoted = line(file('quoted.json', '{"setup":{"admin_password":never-shown-1}}'));
    expect(quoted).toContain('it is not valid JSON.');
    expect(quoted).not.toContain('never');
  });

  it.each(['[]', '"text"', 'null'])('that holds %s and no settings is told', text => {
    expect(line(file('other.json', text))).toContain('it is not a JSON object');
  });

  it('that is a folder is told', () => {
    mkdirSync(join(dir, 'folder.ini'));
    expect(line(join(dir, 'folder.ini'))).toContain('it cannot be read');
  });

  it('is not replaced by a file in the working folder', () => {
    file('aimeat.json', '{"operator":{"name":"Alpha"}}');
    expect(line(join(dir, 'nowhere.json'))).toContain('nowhere.json is not used');
  });

  it('is one Security page entry, which closes at a start that reads the file', async () => {
    const storage = new SqliteStorage(':memory:') as unknown as Storage;
    const path = join(dir, 'named.json');
    const start = async () => settleFileIncidentsAtStart(storage, config, said({ configPath: path }).loaded.unreadFiles);
    await start();
    expect(await entries(storage)).toMatchObject([{ status: 'open', params: { file: path, reason: 'there is no such file' } }]);
    file('named.json', '{"operator":{"name":"Alpha"}}');
    await start();
    expect((await entries(storage)).map(i => i.status)).toEqual(['resolved']);
  });

  it.each([
    ['good.json', '{"operator":{"name":"Alpha"}}'],
    ['good.ini', '[operator]\nname=Alpha\n'],
    ['good.env', 'AIMEAT_OPERATOR_NAME=Alpha\n'],
  ])('that reads starts the node with its settings: %s', (name, text) => {
    const { lines, loaded } = said({ configPath: file(name, text) });
    expect([loaded.config.operator.name, loaded.fileName]).toEqual(['Alpha', `file:${join(dir, name)}`]);
    expect([lines, loaded.unreadFiles]).toEqual([[], []]);
  });
});

describe('a file the node finds in the working folder', () => {
  it('and cannot parse is named in the log, and the node starts', () => {
    const path = file('aimeat.json', BROKEN);
    const { lines, loaded } = said({});
    expect([lines.length, loaded.fileName]).toEqual([1, null]);
    expect(lines[0]).toContain(`${path} is not used: it is not valid JSON (line 3 column`);
    expect(lines[0]).not.toContain('never-shown-1');
  });

  it('and cannot parse is one Security page entry, which closes when the file reads', async () => {
    const storage = new SqliteStorage(':memory:') as unknown as Storage;
    const path = file('aimeat.json', BROKEN);
    const start = async () => settleFileIncidentsAtStart(storage, config, said({}).loaded.unreadFiles);

    await start();
    await start();
    const [entry, ...more] = await entries(storage);
    expect(more).toEqual([]);
    expect(entry).toMatchObject({ status: 'open', code: 'CONFIG_FILE_NOT_READ', params: { file: path } });
    expect(entry.detail).not.toContain('never-shown-1');

    file('aimeat.json', '{"operator":{"name":"Alpha"}}');
    await start();
    expect((await entries(storage)).map(i => i.status)).toEqual(['resolved']);
  });

  it('is no entry when another file was named with --config, or when there is no file', () => {
    expect(said({}).loaded.unreadFiles).toEqual([]);
    file('aimeat.json', BROKEN);
    expect(said({ configPath: file('named.ini', '[operator]\nname=Alpha\n') }).loaded.unreadFiles).toEqual([]);
    expect(said({}).loaded.unreadFiles).toHaveLength(1);
  });
});
