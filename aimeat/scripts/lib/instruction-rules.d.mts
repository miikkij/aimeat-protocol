/**
 * @file scripts/lib/instruction-rules.d.mts
 * @description Types for instruction-rules.mjs, so check-instructions.ts and its test can import it.
 * @version-history
 *   v1.0.0 -- 2026-11-15 -- Initial.
 *   v1.1.0 -- 2026-11-26 -- supersededProblems.
 *   v1.2.0 -- 2026-12-14 -- AGENTS_CEILING_BYTES and agentsSizeProblems.
 */
export function liveCountProblems(text: string, file: string): string[];
export const AGENTS_CEILING_BYTES: number;
export function agentsSizeProblems(bytes: number): string[];
export function missingAgentsRules(text: string): string[];
export function supersededProblems(text: string, file: string): string[];
export function instructionPathProblems(text: string, file: string, exists: (p: string) => boolean): string[];
