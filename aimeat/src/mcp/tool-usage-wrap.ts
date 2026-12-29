/**
 * @file src/mcp/tool-usage-wrap.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Measures every MCP tool call, in the one place every MCP tool is registered.
 *   Design: docs/internal/telemetria/02-design.md
 *
 *   WHY HERE. MCP is the primary way into this node and, until this file, the only trace any tool
 *   call left was a boolean marker saying an owner had once made their first one. Which tool is
 *   carrying the work, which one fails, which one nobody has ever called: none of it was
 *   answerable. Wrapping at registration means all ~250 tools are covered by one change and a new
 *   tool is measured the day it is added, with nothing for its author to remember.
 *
 *   IT WRAPS THE LAST FUNCTION ARGUMENT. `mcp.tool` has five overloads and `mcp.registerTool` one,
 *   and in every one of them the handler is the final argument. Matching on "last arg that is a
 *   function" is therefore total, where matching on arity would break the first time a new overload
 *   appeared.
 * @structure
 *   - wrapToolHandler(register, principal, storage?) -- returns a registrar that times and records each call
 * @usage
 *   patchable.tool = wrapToolHandler(gatedTool, () => agentGaii);
 * @version-history
 *   2026-12-27 — A writing tool in the name of a read-only account is refused (consumer accounts phase 7).
 *   2026-12-23 — What a limited account may call is asked of usage-watch-record/open-routes.ts, which the REST
 *     guard asks too (security review portion 49, coherence C3).
 *   2026-12-23 — The request context names the running tool, so an act noted inside it says which tool
 *     did it (utils/request-context.ts currentCall; security review portion 38).
 *   2026-12-17 — A usage watch step that holds the caller refuses the tool before it runs: a limited
 *     account keeps the read-only tools and its export, a blocked act is refused alone.
 *   2026-12-15 — `answerChars` is counted by answerTextChars (models/answer-budget.ts), the count the
 *     remote tool rows use too; answerCharsOf is gone (coherence R7, R16). Same numbers.
 *   2026-11-24 — Every call records `answerChars`, the characters of text in its result. An answer
 *     that grows with the caller's data passed the limit a client accepts (a workspace index of
 *     1040 records was 375 kB) and nothing on the node had measured it.
 *   2026-11-21 — A failing result is recorded with the error code it names as its reason
 *     (`tool_error_result` when it names none), and an INVALID_INPUT result as `refused`, not
 *     `error`: one call in seven to aimeat_app_tool_invoke failed and the report could not say why.
 *   2026-11-20 — A tool an agent ran notes its words in services/ai-standing/use.ts, for the owner's
 *     feed line when the word is one the person gives by name.
 *   2026-11-04 —actorKindOf reads usageActorOfPrincipal (services/caller-facts.ts), the one test of a
 *     principal's shape, with the same answers (codebase analysis 2026-11-03, item B1).
 *   2026-10-28 — A refusal's `Held: [...]` list is not read as words the agent lacks: a refused
 *     provenance declaration asked the owner for every word the agent held.
 *   2026-10-16 — A SCOPE_DENIED result is read from its code in either shape a tool answers with:
 *     `SCOPE_DENIED: …` text and a JSON object whose `error` is SCOPE_DENIED (QA audit E5-04).
 *   v1.2.1 — 2026-10-05 — Notes every word a tool needs (requiredScopesForTool; secaudit 2026-10, C3).
 *   v1.2.0 — 2026-10-02 — A successful call notes the permission its tool needs (services/scope-use.ts).
 *   v1.1.0 — 2026-09-30 — A SCOPE_DENIED result to an agent is noted as a refusal
 *     (services/agent-refusals.ts), as auth/deny.ts notes the REST one.
 *   v1.0.0 — 2026-08-14 — Initial: MCP tool calls become a measured surface.
 */
import { recordUsageCall } from '../services/usage/usage-buffer.js';
import { noteAgentRefusal } from '../services/agent-record/refusals.js';
import { noteScopeUse } from '../services/scope/use.js';
import { noteStandingUse } from '../services/ai-standing/use.js';
import { requiredScopesForTool } from '../tool-catalog/scopes.js';
import { isGEAI, ownerGhiiOf } from '../utils/gaii.js';
import { noteCurrentTool } from '../utils/request-context.js';
import type { Storage, UsageActorKind } from '../storage/interface.js';
import { readOnlyRefusal, toolOpenWhenReadOnly } from '../services/account/read-only.js';
import { usageActorOfPrincipal } from '../services/caller-facts.js';
import { answerTextChars } from '../models/answer-budget.js';
import { toolOnlyReads } from '../services/usage-watch-record/open-routes.js';
import { accountHold, actionHold, holdMessage } from '../services/usage-watch-record/steps-enforce.js';

/** A usage watch step that holds this caller for this tool, as the refusal's code and words. */
function watchHoldFor(principal: string, tool: string): { code: string; message: string } | null {
  const account = ownerGhiiOf(principal);
  const act = actionHold(account, principal, tool);
  if (act) return { code: 'ACTION_BLOCKED', message: holdMessage(act) };
  if (toolOnlyReads(tool)) return null;
  const hold = accountHold(account);
  return hold ? { code: 'ACCOUNT_LIMITED', message: holdMessage(hold) } : null;
}

type AnyFn = (...args: unknown[]) => unknown;

/** What kind of principal this is, read from the identity's own shape rather than from a session. */
export function actorKindOf(principal: string): UsageActorKind {
  return usageActorOfPrincipal(principal);
}

/** An MCP result that says it failed without throwing. Both shapes count as an error. */
function isErrorResult(value: unknown): boolean {
  return !!value && typeof value === 'object' && (value as { isError?: unknown }).isError === true;
}

/**
 * Note an MCP permission refusal of an agent for its owner (services/agent-record/refusals.ts), as
 * auth/deny.ts notes the REST one. Only an agent principal has a card to note it on; `words` empty
 * notes nothing. Shared with mcp/scope-denied-answer.ts, the refusal of an unregistered tool.
 */
export function noteMcpScopeRefusal(principal: string, words: string[], toolName: string): void {
  if (words.length === 0 || actorKindOf(principal) !== 'agent') return;
  noteAgentRefusal({ sub: principal, roles: ['agent'] }, words, false, `MCP ${toolName}`);
}

/** The first text part of a tool result, or '' when it has none. */
function firstText(value: unknown): string {
  const content = (value as { content?: Array<{ text?: unknown }> }).content;
  return Array.isArray(content) && typeof content[0]?.text === 'string' ? content[0].text : '';
}

/** The error code a failing tool result carries: `CODE: …` text, or a JSON object's `error` or `code`. */
export function resultErrorCode(text: string): string | undefined {
  const prefixed = /^([A-Z][A-Z0-9_]+):/.exec(text)?.[1];
  if (prefixed) return prefixed;
  if (!text.trimStart().startsWith('{')) return undefined;
  try {
    const o = JSON.parse(text) as { error?: unknown; code?: unknown };
    const code = typeof o.error === 'string' ? o.error : typeof o.code === 'string' ? o.code : undefined;
    return code && /^[A-Z][A-Z0-9_]+$/.test(code) ? code : undefined;
  } catch {
    // eslint-disable-next-line aimeat/no-silent-catch -- text that only starts like JSON carries no code
    return undefined;
  }
}

/**
 * The permission words a SCOPE_DENIED tool result names, or none. A tool refuses in the
 * `SCOPE_DENIED: …` shape of mcp/tool-error.ts or as a JSON object whose `error` is SCOPE_DENIED
 * (aimeat_memory_write), and names the word in its sentence, quoted or not; a result that names none
 * is not noted, because a refusal the owner cannot act on helps nobody. A `Held: [...]` list is what
 * the caller has, not what it lacks, and is left out (services/ai-provenance/provenance.ts ProvenanceScopeError);
 * services/agent-record/refusals.ts also drops any word the agent's record holds.
 */
export function scopeDeniedWords(value: unknown): string[] {
  const content = (value as { content?: Array<{ type?: string; text?: unknown }> }).content;
  const text = Array.isArray(content) && typeof content[0]?.text === 'string' ? content[0].text : '';
  if (resultErrorCode(text) !== 'SCOPE_DENIED') return [];
  const asked = text.replace(/\bHeld:\s*\[[^\]]*\]/g, '');
  return [...new Set([...asked.matchAll(/\b([a-z]+:[a-z*][a-z0-9*-]*)\b/g)].map((m) => m[1]))];
}

/**
 * Wrap a tool registrar so every handler it registers is timed and recorded. `register` is the
 * already-scope-gated registrar, so a tool this agent may not see is never wrapped and never
 * counted — a filtered tool was not called, it was not offered. With `storage` a read-only account's
 * writing tools are refused; every MCP session passes it (mcp/tool-registrar.ts).
 */
export function wrapToolHandler(register: AnyFn, principal: () => string, storage?: Pick<Storage, 'getOwner'>): AnyFn {
  return (...args: unknown[]) => {
    const name = args[0] as string;
    const last = args.length - 1;
    const handler = args[last];
    if (typeof handler !== 'function') return register(...args);

    const wrapped = async (...handlerArgs: unknown[]): Promise<unknown> => {
      const startedAt = Date.now();
      const gaii = principal();
      let outcome: 'ok' | 'refused' | 'error' = 'ok';
      let reason = '';
      let answerChars = 0;
      try {
        // A step of the usage watch that holds this caller (services/usage-watch-record/steps-enforce.ts):
        // a limited account keeps the read-only tools and its export; a blocked act is refused alone.
        // An account the operator keeps read only is asked after it (services/account/read-only.ts).
        const held = watchHoldFor(gaii, name)
          ?? (storage && !toolOpenWhenReadOnly(name, handlerArgs[0]) ? await readOnlyRefusal(storage, gaii, !isGEAI(gaii)) : null);
        if (held) {
          outcome = 'refused';
          reason = held.code;
          return { isError: true, content: [{ type: 'text', text: `${held.code}: ${held.message}` }] };
        }
        noteCurrentTool(name);
        const result = await (handler as AnyFn)(...handlerArgs);
        answerChars = answerTextChars((result as { content?: unknown } | null | undefined)?.content);
        if (isErrorResult(result)) {
          // The code the result names is the reason, so a report can tell a refused input from a
          // fault. A refused input is the caller's to correct: `refused`, the way the metered gate
          // records the refusals it makes (storage/types/usage.ts, UsageOutcome).
          const code = resultErrorCode(firstText(result));
          outcome = code === 'INVALID_INPUT' ? 'refused' : 'error';
          reason = code ?? 'tool_error_result';
          // A tool that refused the agent a permission is the MCP half of auth/deny.ts: the same
          // note on the agent's card and open tasks (services/agent-record/refusals.ts).
          noteMcpScopeRefusal(gaii, scopeDeniedWords(result), name);
        } else if (actorKindOf(gaii) === 'agent') {
          // The word this tool needs, for the narrowing a `*` agent's owner is offered
          // (services/scope/use.ts decides at flush whether the agent holds `*`).
          const words = requiredScopesForTool(name);
          if (words.length) noteScopeUse(gaii, words);
          // A tool on a word the person gives by name ran without asking (services/ai-standing/use.ts).
          if (words.length) noteStandingUse(gaii, words, `tool ${name}`);
        }
        return result;
      } catch (err) {
        // Recorded, then rethrown untouched. Swallowing here would turn a failing tool into a
        // silently failing one, which is the opposite of what measuring it is for.
        outcome = 'error';
        reason = err instanceof Error ? err.name : 'throw';
        throw err;
      } finally {
        recordUsageCall({
          ownerGhii: ownerGhiiOf(gaii),
          actorGaii: gaii,
          actorKind: actorKindOf(gaii),
          surface: 'mcp',
          coordinate: name,
          outcome,
          reason,
          durationMs: Date.now() - startedAt,
          answerChars,
        });
      }
    };

    const next = [...args];
    next[last] = wrapped;
    return register(...next);
  };
}
