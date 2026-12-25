export interface Check { script: string; label: string; slow?: boolean; githubOnly?: boolean; reach?: readonly RegExp[]; plainArgs?: string }
export const FIELD_REACH_TRIGGERS: readonly RegExp[];
export const TEST_TYPES_INPUTS: readonly RegExp[];
export function reaches(inputs: readonly RegExp[], file: string): boolean;
export const FAST_CHECKS: Check[];
export const AUDIT_CHECKS: Check[];
