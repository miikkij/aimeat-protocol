/**
 * @file src/mcp/scope-denied-answer.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Answer a call to a tool this session's permissions do not allow with SCOPE_DENIED and
 *   the permission it needs, and note the refusal for the owner, instead of the SDK's "Tool X not
 *   found" (or "disabled" when a permission was removed during the session).
 *
 *   WHY. A tool the agent's permissions filter out is not registered (mcp/index.ts), so it stays out
 *   of tools/list, which is right: a tool that is not offered was not refused. A call by name anyway,
 *   from a skill or a handbook that names the tool, got "Tool X not found", and the agent told its
 *   person the tool does not exist; the owner's agent card showed no refusal to grant (QA audit
 *   E5-04). REST answers the same refusal with SCOPE_DENIED and notes it (auth/deny.ts denyScope403).
 *
 *   Since 2026-10-17 a tool whose missing permissions the agent's person can allow with one press is
 *   registered and listed (mcp/permission-ask-gate.ts), so this answer is also what such a listed
 *   tool says when it is called before the person has allowed it.
 *
 *   HOW. As mcp/moved-tools-answer.ts: the SDK's one tools/call request handler is wrapped after the
 *   tools are registered. A call whose tool needs a permission this request's token does not hold is
 *   answered here; every other call goes to the SDK handler unchanged.
 *
 *   THE CLIENT SHOWS THE ADDRESS ITSELF (MCP elicitation, URL mode). A client that says it can open
 *   an address for its person (`elicitation.url` in its capabilities) gets the allow address as a
 *   URL-mode elicitation instead of a sentence its model must pass on: on 2026-07-28 an
 *   `input_required` result the client answers and then retries the call with, on a 2025-era session
 *   the -32042 UrlElicitationRequiredError. The person adds the permission on that page, the client
 *   retries, and the call works (a token older than the permission is refreshed first,
 *   mcp/permission-ask-gate.ts). A retry that still lacks the permission (the person declined, or
 *   did not finish) answers the sentence, so the client is never asked twice for the same call. This
 *   is the only question the node asks over MCP: no confirmation is asked before a deletion or a
 *   purchase, because the client asks its person before every tool call already (decision
 *   decision-mcp-elicitation-only-for-a-missing-permission-no-confirmatio, 2026-11-29). An operator's
 *   permission, which no person's page offers, keeps the sentence.
 * @structure scopeDeniedText · clientOpensUrls · answerScopeDeniedTools(mcp, opts) · switchOffUncheckedTools(mcp, missingWords)
 * @usage answerScopeDeniedTools(mcp, { missingWords: (name) => [...], principal: () => agentGaii, baseUrl, storage });
 * @version-history
 *   2026-12-15 — When the tools/call handler cannot be wrapped, every registered tool this token may not
 *     call is switched off, and the server is not built when the registered tools cannot be read
 *     either. A listed tool the person had not allowed ran unchecked on an SDK that moved its handler
 *     map (F-471899bff2).
 *   2026-12-05 — An agent an organisation's identity provider connected is told that the organisation
 *     decides a permission its groups do not give; no allow address and no note for the owner
 *     (wish-yrityksen-tunnistuspalvelu-p-tt-mcp-p-syst).
 *   2026-11-29 — A client that supports URL-mode elicitation gets the allow address as one
 *     (wish-mcp-elicitation-vahvistus-poistoille-ja-maksuille-lupaosoite).
 *   2026-10-20 — Imports the MCP SDK v2 packages (@modelcontextprotocol/server, /node, /client) in place of @modelcontextprotocol/sdk, through the official codemod (SDK v2 migration step 4b).
 *   2026-10-20 — The tools/call handler is wrapped through mcp/sdk-seams.ts.
 *   2026-10-17 — The answer tells the AI what it may not do in plain words and hands it the address
 *     where the person allows it with one press (services/permission-ask.ts). The permission word
 *     stays at the end, for the agent's own records, with the instruction not to show it to the
 *     person (wish-puuttuva-lupa-ai-neuvoo-ihmist-yhdell-salli-painikkeella-eik).
 *   2026-10-16 — Initial (QA audit E5-04).
 */
import { randomUUID } from 'node:crypto';
import { inputRequired, UrlElicitationRequiredError, type McpServer } from '@modelcontextprotocol/server';
import type { Storage } from '../storage/interface.js';
import { noteMcpScopeRefusal } from './tool-usage-wrap.js';
import { toolError } from './tool-error.js';
import { allowElicitation, permissionAskText, plainPermission } from '../services/permission-ask.js';
import { logger } from '../utils/logger.js';
import { wrapToolsCall, registeredTools, seamsPresent } from './sdk-seams.js';

export interface ScopeDeniedOptions {
  /** The permission words tool `name` needs and this request's token lacks; empty when it may be called. */
  missingWords: (name: string) => string[];
  /** The session's principal, for the owner's note. */
  principal: () => string;
  /** The node's public address, for the address the person allows the permission at. */
  baseUrl: string;
  /** For the person's language in the elicitation's line; without it the sentence answer is kept. */
  storage?: Storage;
  /**
   * Of the missing words, the ones the organisation's groups do not give this session's agent, when
   * an organisation's identity provider connected it; null for every other agent.
   */
  organisationWithholds?: (words: string[]) => Promise<string[] | null>;
}

/** The key of the one input request this answer makes. */
export const ALLOW_INPUT_KEY = 'allow';

interface CallExtra {
  mcpReq?: { envelope?: Record<string, unknown>; inputResponses?: Record<string, unknown> };
}

/**
 * Which way this request's client opens an address for its person, if it does: `modern` when the
 * 2026-07-28 per-request capabilities name URL-mode elicitation, `legacy` when a 2025-era session's
 * initialize did, null when neither.
 */
export function clientOpensUrls(mcp: McpServer, extra: unknown): 'modern' | 'legacy' | null {
  const envelope = (extra as CallExtra | undefined)?.mcpReq?.envelope;
  if (envelope) {
    const caps = envelope['io.modelcontextprotocol/clientCapabilities'] as { elicitation?: { url?: unknown } } | undefined;
    return caps?.elicitation?.url !== undefined ? 'modern' : null;
  }
  const caps = mcp.server.getClientCapabilities() as { elicitation?: { url?: unknown } } | undefined;
  return caps?.elicitation?.url !== undefined ? 'legacy' : null;
}

/**
 * The answer an agent reads: the code REST answers with, what it may not do yet in plain words, and
 * the address it hands the person. The permission word closes the text, for the agent's own
 * records; the person never needs it.
 */
export function scopeDeniedText(name: string, words: string[], opts: { baseUrl: string; agentGaii: string }): string {
  const quoted = words.map((w) => `"${w}"`).join(' and ');
  return toolError('SCOPE_DENIED',
    `${permissionAskText({ baseUrl: opts.baseUrl, agentGaii: opts.agentGaii, tool: name, words })} `
    + `(For your records, not for the person: ${name} needs the permission ${quoted}.)`).content[0].text;
}

/**
 * The answer for an agent an organisation's identity provider connected, when the permission is one
 * its groups do not give (services/sso-record/scopes.ts): the person has no page that allows it.
 */
export function organisationDeniedText(name: string, words: string[]): string {
  // The plain sentence of a permission may end with its own full stop; this text adds one.
  const plain = words.map((w) => plainPermission(w)).filter((s): s is string => !!s).map((s) => (s.endsWith('.') ? s.slice(0, -1) : s));
  const quoted = words.map((w) => `"${w}"`).join(' and ');
  return toolError('SCOPE_DENIED',
    `You may not do this for the person${plain.length ? `: ${plain.join('; ')}` : ''}. The person's organisation manages what you may do here, and it has not given this. `
    + 'The person cannot allow it themselves: their organisation decides it, through the group the person is in at its identity provider. '
    + 'Tell them that in their own language, without naming any permission or tool. '
    + `(For your records, not for the person: ${name} needs the permission ${quoted}.)`).content[0].text;
}

export function answerScopeDeniedTools(mcp: McpServer, opts: ScopeDeniedOptions): void {
  // The SDK has no public way to wrap tools/call; mcp/sdk-seams.ts reaches its handler map.
  const wrapped = wrapToolsCall(mcp, (original) => async (request, extra) => {
    const name = typeof request.params?.name === 'string' ? request.params.name : '';
    const words = name ? opts.missingWords(name) : [];
    if (words.length === 0) return original(request, extra);
    // An agent the person's organisation manages, and a permission its groups do not give: the
    // person cannot allow it, so the answer says who decides, and no allow address or note is made.
    const withheld = opts.organisationWithholds ? await opts.organisationWithholds(words) : null;
    if (withheld && withheld.length > 0) {
      return { content: [{ type: 'text', text: organisationDeniedText(name, withheld) }], isError: true };
    }
    // The MCP half of auth/deny.ts: the same note on the agent's card and its open tasks.
    noteMcpScopeRefusal(opts.principal(), words, name);
    const text = scopeDeniedText(name, words, { baseUrl: opts.baseUrl, agentGaii: opts.principal() });
    const opens = opts.storage ? clientOpensUrls(mcp, extra) : null;
    // A retry that answered our question and still lacks the permission gets the sentence.
    const answered = (extra as CallExtra | undefined)?.mcpReq?.inputResponses?.[ALLOW_INPUT_KEY] !== undefined;
    if (opens && !answered) {
      const ask = await allowElicitation(opts.storage!, opts.baseUrl, opts.principal(), words);
      if (ask && opens === 'modern') {
        return inputRequired({ inputRequests: { [ALLOW_INPUT_KEY]: inputRequired.elicitUrl({ message: ask.message, url: ask.url }) } });
      }
      if (ask) throw new UrlElicitationRequiredError([{ mode: 'url', message: ask.message, url: ask.url, elicitationId: randomUUID() }], text);
    }
    return { content: [{ type: 'text', text }], isError: true };
  });
  if (!wrapped) switchOffUncheckedTools(mcp, opts.missingWords);
}

/**
 * The tools/call handler could not be wrapped: no tool is registered, or an SDK release moved the
 * handler map (mcp/sdk-seams.ts). The wrapper above is then the only permission check a listed tool
 * has, because a tool the person can allow with one press is registered and enabled before it is
 * allowed (mcp/permission-ask-gate.ts). So every registered tool this token may not call is switched
 * off through the SDK's own disable(): such a call answers "not found" or "disabled", and the ask path
 * is lost while the check holds. When the registered tools cannot be read either, nothing can be
 * switched off, and the server is not built: no tool runs unchecked (F-471899bff2). Answers how many
 * tools were switched off.
 */
export function switchOffUncheckedTools(mcp: McpServer, missingWords: (name: string) => string[]): number {
  const seams = seamsPresent(mcp);
  if (!seams.registeredTools) {
    throw new Error('MCP: the SDK hides both its tools/call handler and its registered tools, so no permission check can run; the server is not built (mcp/sdk-seams.ts)');
  }
  let off = 0;
  for (const [name, tool] of Object.entries(registeredTools(mcp))) {
    if (!tool.enabled || missingWords(name).length === 0) continue;
    tool.disable();
    off++;
  }
  if (off > 0) logger.warn('scope-denied: the MCP server has no tools/call handler to wrap; the tools this token may not call were switched off', { tools: off });
  return off;
}
