/**
 * @file connect-start-command.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The command an entry in Claude Desktop's settings starts the connector with
 *   (src/cli/connect/clients/start-command.ts). It has to work after the command that wrote it has
 *   ended: `npx` puts `aimeat` on PATH for one run only, so an entry with the bare name left Claude
 *   Desktop with a program it could not find.
 * @structure a package runner's cache · a global install · neither · the source tree
 * @usage pnpm exec vitest run test/unit/connect-start-command.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { startCommand } from '../../src/cli/connect/clients/start-command.js';

const SERVE = ['connect', 'serve'];
const program = process.platform === 'win32' ? 'aimeat.cmd' : 'aimeat';
const byName = (words: string[]) => process.platform === 'win32'
    ? { command: 'cmd', args: ['/c', ...words, ...SERVE] }
    : { command: words[0], args: [...words.slice(1), ...SERVE] };

let root = '';
beforeEach(() => { root = realpathSync(mkdtempSync(join(tmpdir(), 'aimeat-start-'))); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

/** Creates a file and answers with its path. */
function file(...parts: string[]): string {
    const path = join(root, ...parts);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, '');
    return path;
}
const path = (...files: string[]) => ({ PATH: files.map(f => dirname(f)).join(delimiter) });

describe('the command an entry starts the connector with', () => {
    it('run through npx: npx again, although npx has put aimeat on PATH for this run', () => {
        const script = file('_npx', 'ab12', 'node_modules', 'aimeat', 'dist', 'index.js');
        const shim = file('_npx', 'ab12', 'node_modules', '.bin', program);
        expect(startCommand(SERVE, { script, env: path(shim) })).toEqual(byName(['npx', '-y', 'aimeat']));
    });

    it('run through pnpm dlx: npx, because that cache is emptied too', () => {
        const script = file('dlx-9f3', 'node_modules', 'aimeat', 'dist', 'index.js');
        expect(startCommand(SERVE, { script, env: path(script) })).toEqual(byName(['npx', '-y', 'aimeat']));
    });

    it('a global install: the name, which keeps working after an update', () => {
        const script = file('npm', 'node_modules', 'aimeat', 'dist', 'index.js');
        expect(startCommand(SERVE, { script, env: path(file('npm', program)) })).toEqual(byName(['aimeat']));
    });

    it('not on PATH: this Node and this script by their full paths', () => {
        const script = file('checkout', 'dist', 'index.js');
        expect(startCommand(SERVE, { script, node: '/opt/node', env: { PATH: '' } }))
            .toEqual({ command: '/opt/node', args: [script, ...SERVE] });
    });

    it('a project\'s own node_modules/.bin does not count as PATH', () => {
        const script = file('project', 'node_modules', 'aimeat', 'dist', 'index.js');
        const shim = file('project', 'node_modules', '.bin', program);
        expect(startCommand(SERVE, { script, node: '/opt/node', env: path(shim) }))
            .toEqual({ command: '/opt/node', args: [script, ...SERVE] });
    });

    it('run from the TypeScript source: the name, because plain Node does not start that file', () => {
        expect(startCommand(SERVE, { script: file('src', 'index.ts'), env: { PATH: '' } })).toEqual(byName(['aimeat']));
    });
});
