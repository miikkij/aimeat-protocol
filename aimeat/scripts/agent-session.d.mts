/**
 * @file scripts/agent-session.d.mts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Types for scripts/agent-session.mjs, so the tests that import it are type-checked.
 */
export interface RuleFile { file: string; paths: string[] }
export function ruleFiles(): RuleFile[];
export function rulesFor(repoPaths: string[]): RuleFile[];
export function findBash(
    platform?: string,
    env?: Record<string, string | undefined>,
    exists?: (path: string) => boolean,
    gitExecPath?: () => string,
): string | null;
