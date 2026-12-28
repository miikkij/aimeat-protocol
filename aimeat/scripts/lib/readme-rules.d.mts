export const LEFT_OUT_SECTIONS: Map<string, string>;
export function headingAnchors(markdown: string): Set<string>;
export function readmeProblems(input: {
  content: string;
  tracked: Set<string>;
  read: (path: string) => string;
  nodeVersion: string;
}): string[];
