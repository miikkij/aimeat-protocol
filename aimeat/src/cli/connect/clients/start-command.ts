/**
 * @file start-command.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The command another program's settings file starts this connector with, long after
 *   the command that wrote it has ended.
 *
 *   `aimeat` alone works only when a global install put it on PATH. The documented way to run this
 *   command is `npx aimeat connect client claude-desktop`, and npx puts `aimeat` on PATH for the time
 *   of that one run only, so the entry it left named a program Claude Desktop could not find.
 *
 *   1. Run from the cache of npx or `pnpm dlx`: `npx -y aimeat`, which fetches it again when needed.
 *   2. `aimeat` on PATH outside a project's node_modules: `aimeat`, which follows an update.
 *   3. Otherwise this Node and this script, by their full paths.
 * @structure startCommand
 * @usage const { command, args } = startCommand(['connect', 'serve']);
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial: the entry written through npx starts.
 */
import { existsSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { findOnPath } from '../command-path.js';

interface Where {
    env?: NodeJS.ProcessEnv;
    platform?: NodeJS.Platform;
    /** The script this process runs, and the Node it runs on. */
    script?: string;
    node?: string;
}

/** A folder a package runner keeps for one run: npx's `_npx`, pnpm's `dlx`. */
const RUNNER_CACHE = /[\\/](_npx|dlx(-[^\\/]*)?)[\\/]/;
/** A project's own programs, on PATH only inside `pnpm exec` or a package script. */
const PROJECT_BIN = /[\\/]node_modules[\\/]\.bin[\\/]/;

export function startCommand(args: string[], where: Where = {}): { command: string; args: string[] } {
    const platform = where.platform ?? process.platform;
    const script = where.script ?? process.argv[1] ?? '';
    // On Windows npx and a global aimeat are .cmd files, which only cmd.exe starts.
    const named = (words: string[]) => platform === 'win32'
        ? { command: 'cmd', args: ['/c', ...words, ...args] }
        : { command: words[0], args: [...words.slice(1), ...args] };

    if (RUNNER_CACHE.test(script)) return named(['npx', '-y', 'aimeat']);

    const lasting = (file: string) => !RUNNER_CACHE.test(file) && !PROJECT_BIN.test(file);
    // A TypeScript source file is run by a development loader, which the full path would leave out.
    if (!script || script.endsWith('.ts') || findOnPath('aimeat', { env: where.env, platform, accept: lasting })) return named(['aimeat']);

    const full = existsSync(script) ? realpathSync(script) : resolve(script);
    return { command: where.node ?? process.execPath, args: [full, ...args] };
}
