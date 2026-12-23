/**
 * @file claude.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Claude Code and Claude Desktop adapters. They are the two clients that do NOT take
 *   a plain remote entry with a token in it:
 *     - Claude Code has `headersHelper`, a command whose stdout becomes the request headers. That
 *       is strictly better than a static header: the token never enters ~/.claude.json and a
 *       re-authenticated agent is picked up without editing anything.
 *     - Claude Desktop's config file is stdio-only. A `url` field there is not merely ignored: the
 *       app drops the whole mcpServers block on startup. So Desktop is connected over the local
 *       connector (`aimeat connect serve`), which is a real stdio MCP server and needs no token in
 *       the file either.
 * @structure
 *   - claudeCodeAdapter — runs `claude mcp add-json` when the CLI is present, prints it when not.
 *   - claudeDesktopAdapter — merges a stdio entry into claude_desktop_config.json.
 * @usage Registered in clients/registry.ts as `claude-code` and `claude-desktop`.
 * @version-history
 *   2026-12-23 — The Desktop entry starts when this command was run through npx (start-command.ts),
 *     and is written where a Claude Desktop from the Windows Store package reads it.
 *   2026-10-15 — The Desktop adapter reports the surface it wrote (WriteResult.surface), so the
 *     summary prints `--surface` only when it was applied (feature-list audit #6).
 *   v1.0.0 — 2026-08-02 — Initial creation: one-command client connect.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { ClientAdapter, ClientTarget, WriteResult } from './types.js';
import { backup, objectAt, readJsonFile, writeJsonFile } from './fs-merge.js';
import { writeHeadersHelper } from './launcher.js';
import { startCommand } from './start-command.js';

function claudeCodeConfigPath(): string {
    return join(homedir(), '.claude.json');
}

/**
 * The private AppData folder of a Claude Desktop installed as a Windows package, when Windows gave it
 * one that holds a Claude folder: the program then reads its settings there and not in %APPDATA%.
 * AIMEAT Desktop applies the same rule (aimeat-desktop/src-tauri/src/claude_desktop.rs).
 */
function packagedClaudeFolder(): string | null {
    const packages = join(process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), 'Packages');
    if (!existsSync(packages)) return null;
    return readdirSync(packages).filter(name => name.startsWith('Claude_'))
        .map(name => join(packages, name, 'LocalCache', 'Roaming', 'Claude')).find(dir => existsSync(dir)) ?? null;
}

function claudeDesktopConfigPath(): string {
    if (process.platform === 'win32') {
        const packaged = packagedClaudeFolder();
        if (packaged) return join(packaged, 'claude_desktop_config.json');
        const appData = process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming');
        return join(appData, 'Claude', 'claude_desktop_config.json');
    }
    if (process.platform === 'darwin') {
        return join(homedir(), 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json');
    }
    const xdg = process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config');
    return join(xdg, 'Claude', 'claude_desktop_config.json');
}

export const claudeCodeAdapter: ClientAdapter = {
    id: 'claude-code',
    label: 'Claude Code',
    transport: 'http',
    configPath: claudeCodeConfigPath,

    async apply(target: ClientTarget): Promise<WriteResult> {
        const helper = writeHeadersHelper(target);
        const entry = {
            type: 'http',
            url: target.mcpUrl,
            headersHelper: process.platform === 'win32'
                ? `powershell -NoProfile -File "${helper.ps1}"`
                : helper.sh,
        };
        const addJson = `claude mcp add-json ${target.serverName} '${JSON.stringify(entry)}' --scope user`;

        // ~/.claude.json holds far more than MCP servers, so let Claude Code write its own file
        // rather than hand-editing it here.
        const claude = spawnSync('claude', ['mcp', 'add-json', target.serverName, JSON.stringify(entry), '--scope', 'user'], {
            encoding: 'utf8', shell: process.platform === 'win32',
        });

        if (claude.status === 0) {
            return {
                written: [helper.ps1, helper.sh],
                backedUp: [],
                nextSteps: [
                    'Added to Claude Code at user scope. Verify with:  claude mcp list',
                    'The token stays out of the config: headersHelper reads it from the connector home at connect time.',
                ],
            };
        }

        return {
            written: [helper.ps1, helper.sh],
            backedUp: [],
            manual: `The \`claude\` CLI was not usable here (${claude.error?.message ?? `exit ${String(claude.status)}`}). Run this yourself:\n\n  ${addJson}`,
            nextSteps: ['Then verify with:  claude mcp list'],
        };
    },
};

export const claudeDesktopAdapter: ClientAdapter = {
    id: 'claude-desktop',
    label: 'Claude Desktop',
    transport: 'stdio',
    configPath: claudeDesktopConfigPath,

    async apply(target: ClientTarget): Promise<WriteResult> {
        const file = claudeDesktopConfigPath();
        const config = readJsonFile(file);
        const bak = backup(file);

        // NOTE: no `url` key here, deliberately. Claude Desktop discards the whole mcpServers block
        // when it meets one. The connector is a genuine stdio MCP server and reads its own token.
        const args = ['connect', 'serve'];
        if (target.surface) args.push('--surface', target.surface);

        objectAt(config, 'mcpServers')[target.serverName] = { ...startCommand(args), env: { AIMEAT_HOME: target.home } };

        writeJsonFile(file, config);

        return {
            written: [file],
            backedUp: bak ? [bak] : [],
            surface: target.surface,
            nextSteps: [
                'Quit Claude Desktop completely and open it again, then check Settings > Developer for the aimeat server.',
                'Desktop connects over the local connector (stdio), not the HTTP endpoint: its config file cannot hold a remote URL.',
                `That connector serves the agent stored in ${target.home}.`,
            ],
        };
    },
};
