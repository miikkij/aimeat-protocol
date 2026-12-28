export interface CoreFingerprint { requirements: number; sha256: string }
export const CORE_LEDGER: string;
export function coreRequirements(content: string): string[];
export function coreFingerprint(content: string): CoreFingerprint;
export function coreEditionProblems(input: {
  files: string[];
  read: (path: string) => string;
  ledger: { editions: Record<string, CoreFingerprint & { published: string }> };
}): string[];
