/**
 * @file src/services/prompts/handbook-module.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One module of the agent handbook (tasks, messages, memory and the others), filled for
 *   one caller. GET /v1/agents/me/handbook/:module and aimeat_handbook_get { module } both read it
 *   here. Until 2026-12-14 the node MCP tool had no `module` field: the catalog published one and
 *   the CLI dispatch honoured it, while the MCP schema stripped it and answered the whole surface
 *   handbook, so an agent asking for one module never got it.
 * @structure HANDBOOK_MODULES, HANDBOOK_MODULE_ALIASES, readHandbookModule(deps, gaii, rawModule, acceptLanguage?)
 * @usage
 *   const r = await readHandbookModule({ storage, config }, gaii, 'tasks');
 *   if (!r.ok) return 404 NOT_FOUND with r.message;
 * @version-history
 *   2026-12-14 — Moved out of routes/prompts.ts so the node MCP tool serves the same module text.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { substituteVariables, resolvePromptContent } from './variables.js';
import { handbookFill } from './handbook-fill.js';

/** The modules that have a `tier-1-<name>` prompt. */
export const HANDBOOK_MODULES = ['tasks', 'messages', 'work', 'services', 'memory', 'activity', 'social', 'collaboration', 'appdev', 'mcp'] as const;

/**
 * Names agents commonly guess that have no prompt of their own, each mapped to the closest module,
 * so the answer is useful instead of a 404 the agent has to recover from. Keep it small: it is a
 * backstop, not a permission to invent names. 'onboarding' is the usual guess after
 * aimeat_onboarding_status; tasks is the drill-down, because Hello Integration ends in completing
 * the onboarding test task.
 */
export const HANDBOOK_MODULE_ALIASES: Record<string, string> = {
    onboarding: 'tasks',
};

export type HandbookModuleResult =
    | { ok: true; module: string; content: string }
    | { ok: false; code: 'NOT_FOUND'; message: string };

/** The module's text with its {{variables}} filled for the caller, or why there is none. */
export async function readHandbookModule(
    deps: { storage: Storage; config: Pick<AimeatConfig, 'baseUrl' | 'nodeId' | 'dailyAllowance'> },
    gaii: string,
    rawModule: string,
    acceptLanguage?: string,
): Promise<HandbookModuleResult> {
    const mod = HANDBOOK_MODULE_ALIASES[rawModule] ?? rawModule;
    if (!(HANDBOOK_MODULES as readonly string[]).includes(mod)) {
        return { ok: false, code: 'NOT_FOUND', message: `Unknown module: ${rawModule}. Valid: ${HANDBOOK_MODULES.join(', ')}` };
    }
    const record = await deps.storage.getSystemPrompt(`tier-1-${mod}`);
    if (!record || !record.active) {
        return { ok: false, code: 'NOT_FOUND', message: 'Module handbook not available' };
    }
    const { vars } = await handbookFill(deps, gaii);
    return { ok: true, module: mod, content: substituteVariables(resolvePromptContent(record, acceptLanguage), vars) };
}
