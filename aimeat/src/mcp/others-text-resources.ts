/**
 * @file src/mcp/others-text-resources.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Marks an MCP resource that holds text another account wrote as data, not instructions, as
 *   the tools' answers are marked (mcp/others-text-notice.ts). tool-catalog/others-text.ts decides.
 *
 *   ONE SOURCE FOR THE CLASS. A resource has the class of the tool that reads the same thing
 *   (mcp/resource-gate.ts RESOURCE_READ_TOOL), as it has that tool's permission and area limit. A resource
 *   without an entry there is refused at registration.
 *
 *   WHERE THE NOTICE SITS. It is the last entry of `contents`, with an address of its own. The entries the
 *   resource answered stay as they were, so a client that parses the first one parses it as before.
 *
 *   WHAT IS NOT MARKED. A refusal or a "not found" is the node's own sentence: it is no JSON and names no
 *   media type. The page of the app index is drawn by the client and never read by the model as text.
 *
 *   This wrapper sits inside the resource gate, nearest the resource's own read, so what the gate itself
 *   answers is not marked.
 * @structure withSkillFileNotice(result, skill, own) · withResourceOthersTextNotice(register, deps)
 * @usage patchable.registerResource = withResourceOthersTextNotice(withResourceGate(original, …), { owner, alone });
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (security review portion 87).
 */
import { getAimeatToolDefinition } from '../tool-catalog/definitions.js';
import { marksAnswer } from '../tool-catalog/others-text.js';
import { othersTextBlock } from './others-text-notice.js';
import { writersByInput, writersOf } from './others-text-writers.js';
import { RESOURCE_READ_TOOL } from './resource-gate.js';

type AnyFn = (...args: unknown[]) => unknown;
interface Entry { uri?: string; text?: string; blob?: string; mimeType?: string }

export interface ResourceNoticeDeps {
  /** The caller's account as `owner@node`. */
  owner: () => string;
  /** Whether this organism has only ever had the caller's account. */
  alone: (organismId: string, owner: string) => Promise<boolean>;
}

/** What the read answered as content, or undefined for a refusal, a "not found" and a page the client draws. */
function contentOf(entry: Entry | undefined): { payload: unknown } | undefined {
  if (!entry || entry.mimeType?.startsWith('text/html')) return undefined;
  if (typeof entry.text !== 'string') return typeof entry.blob === 'string' ? { payload: undefined } : undefined;
  if (!entry.mimeType && !/^\s*[[{"]/.test(entry.text)) return undefined;
  try {
    return { payload: JSON.parse(entry.text) as unknown };
  } catch (err) {
    return { payload: { text: entry.text, not_json: String(err) } };
  }
}

const variable = (variables: unknown, name: string): string | null => {
  const v = (variables as Record<string, unknown> | undefined)?.[name];
  return typeof v === 'string' && v ? decodeURIComponent(v) : null;
};

/** The answer with the notice as its last entry; the entries before it stay as they were. */
const withNoticeEntry = <T extends { contents?: unknown[] }>(result: T): T =>
  ({ ...result, contents: [...(result.contents ?? []), { ...othersTextBlock.resource }] });

/**
 * Marks a file of a skill read at its `skill://` address when aimeat_skill_get would mark the same skill. The
 * SDK's SkillsExtension registers that resource itself, after the wrapper below is taken off the server, and
 * its answer holds the file alone, so the skill the read resolved is handed in: its owner is the writer.
 */
export async function withSkillFileNotice<T extends { contents?: unknown[] }>(result: T, skill: object | undefined, own: string): Promise<T> {
  const cls = getAimeatToolDefinition('aimeat_skill_get')?.othersText ?? 'always';
  // A skill that was not resolved names no writer, so its class decides.
  const marked = await marksAnswer(cls, { payload: { skill: skill ?? {} }, own, alone: async () => false });
  return marked ? withNoticeEntry(result) : result;
}

export function withResourceOthersTextNotice(register: AnyFn, deps: ResourceNoticeDeps): AnyFn {
  return (...args: unknown[]) => {
    const name = args[0] as string;
    const tool = RESOURCE_READ_TOOL[name];
    if (!tool) throw new Error(`MCP resource "${name}" names no read tool in mcp/resource-gate.ts RESOURCE_READ_TOOL; add it there.`);
    const cls = getAimeatToolDefinition(tool)?.othersText ?? 'always';
    const last = args.length - 1;
    const read = args[last] as AnyFn;
    if (cls === 'none') return register(...args);

    const next = [...args];
    next[last] = async (...readArgs: unknown[]): Promise<unknown> => {
      const result = await read(...readArgs) as { contents?: Entry[] } | undefined;
      const content = contentOf(result?.contents?.[0]);
      if (!result?.contents || !content) return result;
      const own = deps.owner();
      const organism = name === 'organism-details' ? variable(readArgs[1], 'id') : null;
      // A data package's address names its account, which is who composed it.
      const account = variable(readArgs[1], 'owner');
      if (!(await marksAnswer(cls, {
        payload: content.payload, own, organism,
        writers: writersOf(result) ?? (account ? [account] : writersByInput(tool, undefined)),
        alone: async () => (organism ? deps.alone(organism, own) : false),
      }))) return result;
      return withNoticeEntry(result);
    };
    return register(...next);
  };
}
