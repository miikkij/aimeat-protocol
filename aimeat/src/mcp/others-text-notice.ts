/**
 * @file src/mcp/others-text-notice.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Marks an MCP tool answer that holds text another account wrote as data, not instructions
 *   (tool-catalog/others-text.ts decides, by the tool's class on its catalogue entry). One wrapper for
 *   every tool of the node MCP (v1 and v2) and of the connector MCP.
 *
 *   WHERE THE NOTICE SITS, AND WHY THERE. A client that parses an answer must parse it as before.
 *   Such clients read the first text block, or join every text block and parse the result as JSON; both
 *   are in this repository. So the notice is an embedded RESOURCE block after the last block: its words
 *   reach the model, and a reader of text blocks never sees it. The text blocks are left as they were.
 *   A client may give its model `structuredContent` instead of the blocks, so a tool with an output
 *   schema also carries the notice there, in one optional field its schema declares.
 *
 *   A failing answer is the node's own refusal and is not marked, except from an `always` tool, whose
 *   failure can carry the outside program's own words, and except when the answer states its writer
 *   (another node's refusal of a forwarded call).
 *
 *   A tool that can be forwarded to another node is wrapped whatever its class is, because the answer is
 *   then that node's (mcp/member-node-forward.ts states it).
 *
 *   A tool without a catalogue entry is another server's, registered by name at run time
 *   (mcp/remote-tools.ts): `always`.
 *
 *   The connector imports this file, so it reads no node service: who is in an organism is asked through
 *   `alone` (services/organism/operations/alone.ts on the node).
 * @structure OTHERS_TEXT_URI · OTHERS_TEXT_FIELD · othersTextBlock · withOthersTextNotice(register, deps)
 * @usage const register = withOthersTextNotice(originalRegisterTool, { owner: () => ownerGhiiOf(gaii), alone });
 * @version-history
 *   v1.1.1 — 2026-12-29 — writersByInput reads the answer too (security review portion 90, D-1).
 *   v1.1.0 — 2026-12-28 — A forwarded answer is marked in every class, and a refusal whose writer is stated too
 *     (security review portion 87).
 *   v1.0.1 — 2026-12-26 — Asks writersByInput when the answer states no writer (part `book` of the handbook).
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { z } from 'zod';
import { INPUT_LIMITS } from '../models/input-limits.js';
import { getAimeatToolDefinition } from '../tool-catalog/definitions.js';
import { marksAnswer, OTHERS_TEXT_NOTICE } from '../tool-catalog/others-text.js';
import { isForwardedTool } from '../tool-catalog/member-node.js';
import { accountNamed, organismNamed } from '../tool-catalog/organism-arguments.js';
import { writersByInput, writersOf } from './others-text-writers.js';

type AnyFn = (...args: unknown[]) => unknown;
interface Block { type?: string; text?: string; resource?: { uri?: string } }
interface ToolResult { content?: Block[]; structuredContent?: Record<string, unknown>; isError?: boolean }

export const OTHERS_TEXT_URI = 'aimeat://notice/others-text';
/** The field of `structuredContent` that carries the notice. */
export const OTHERS_TEXT_FIELD = 'others_text_notice';

export const othersTextBlock = {
  type: 'resource' as const,
  resource: { uri: OTHERS_TEXT_URI, mimeType: 'text/plain', text: OTHERS_TEXT_NOTICE },
};

export interface OthersTextDeps {
  /** The caller's account as `owner@node`, for a call of this tool with this input. */
  owner: (tool: string, input: unknown) => string;
  /** Whether this organism has only ever had the caller's account. Absent: not known. */
  alone?: (organismId: string, owner: string) => Promise<boolean>;
}

/** One output schema per declared schema, so the schema cache (tool-schema-cache.ts) still finds one object. */
const extended = new WeakMap<object, object>();

function withNoticeField(schema: unknown): unknown {
  if (!schema || typeof schema !== 'object' || '~standard' in schema) return schema;
  let out = extended.get(schema);
  if (!out) {
    out = { ...schema, [OTHERS_TEXT_FIELD]: z.string().max(INPUT_LIMITS.line).optional() };
    extended.set(schema, out);
  }
  return out;
}

/** What the tool answered, for reading the accounts it names. Text that is not JSON names none, and its class decides. */
function payloadOf(result: ToolResult): unknown {
  if (result.structuredContent) return result.structuredContent;
  const text = result.content?.find(b => b.type === 'text')?.text;
  if (!text || !/^\s*[[{]/.test(text)) return text;
  try {
    return JSON.parse(text);
  } catch (err) {
    return { text, not_json: String(err) };
  }
}

export function withOthersTextNotice(register: AnyFn, deps: OthersTextDeps): AnyFn {
  return (...args: unknown[]) => {
    const name = args[0] as string;
    const last = args.length - 1;
    const handler = args[last];
    const cls = getAimeatToolDefinition(name)?.othersText ?? 'always';
    if (typeof handler !== 'function' || (cls === 'none' && !isForwardedTool(name))) return register(...args);
    const config = args[1] as { outputSchema?: unknown } | undefined;
    // A schema that is no plain shape cannot declare the field, so its structured answer goes without it.
    const declares = !!config?.outputSchema && typeof config.outputSchema === 'object' && !('~standard' in config.outputSchema);

    const marked = async (...handlerArgs: unknown[]): Promise<unknown> => {
      const result = await (handler as AnyFn)(...handlerArgs) as ToolResult | undefined;
      if (!result || typeof result !== 'object' || !Array.isArray(result.content)) return result;
      const stated = writersOf(result);
      if (result.isError && cls !== 'always' && !stated) return result;
      // Another AIMEAT marked its own answer already.
      if (result.content.some(b => b.resource?.uri === OTHERS_TEXT_URI)) return result;
      const input = handlerArgs[0];
      const owner = deps.owner(name, input);
      const organism = organismNamed(input);
      const payload = payloadOf(result);
      if (!(await marksAnswer(cls, {
        payload, own: owner, writers: stated ?? writersByInput(name, input, payload), organism, account: accountNamed(input),
        alone: async () => (organism && deps.alone ? deps.alone(organism, owner) : false),
      }))) return result;
      return {
        ...result,
        content: [...result.content, othersTextBlock],
        ...(declares && result.structuredContent ? { structuredContent: { ...result.structuredContent, [OTHERS_TEXT_FIELD]: OTHERS_TEXT_NOTICE } } : {}),
      };
    };

    const next = [...args];
    if (declares) next[1] = { ...config, outputSchema: withNoticeField(config!.outputSchema) };
    next[last] = marked;
    return register(...next);
  };
}
