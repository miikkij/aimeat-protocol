/**
 * @file src/mcp/app-ref-input.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The registrar wrapper that turns an app named without `.html` into its stored
 *   filename in every node MCP tool's input, before the tool's own handler reads it. Which fields
 *   name an app, per tool, is the table in services/app/app-ref-inputs.ts; this wrapper only runs it.
 *
 *   WHERE IN THE CHAIN. Nearest the handler (mcp/tool-registrar.ts applies it last), so the gates
 *   in front of it see the call as sent and the handler sees the resolved name. A refusal of the
 *   handler names the app as the caller sent it, so it does not say that an app closed to them exists.
 * @structure stringFields · refusalWithNamesSent · withAppRefInput(register, principal, deps)
 * @usage const r = withAppRefInput(register, () => agentGaii, { storage, config });
 * @version-history
 *   2026-12-26 — A refusal repeats the name as sent (services/app-record/app-ref.ts nameAsSent; consumer accounts phase 3).
 *   v1.0.0 — 2026-11-20 — Initial (wish-sovelluksen-nimi-ilman-html-p-tett-kaikkialla).
 */
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { localAccountName } from '../utils/gaii.js';
import { nameAsSent } from '../services/app-record/app-ref.js';
import { APP_REF_INPUTS, normalizeAppRefInput } from '../services/app/app-ref-inputs.js';

type AnyFn = (...args: unknown[]) => unknown;

const stringFields = (input: unknown): Map<string, string> =>
  new Map(Object.entries((input ?? {}) as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === 'string'));

/** The tool's answer; in a refusal every resolved name is written as the caller sent it. */
function refusalWithNamesSent(answer: unknown, sent: Map<string, string>, resolved: Map<string, string>): unknown {
  const changed = [...sent].filter(([field, name]) => resolved.has(field) && resolved.get(field) !== name);
  const refusal = answer as { isError?: boolean; content?: Array<{ type?: string; text?: string }> } | null;
  if (!changed.length || !refusal?.isError || !Array.isArray(refusal.content)) return answer;
  return {
    ...refusal,
    content: refusal.content.map(part => (typeof part.text !== 'string' ? part
      : { ...part, text: changed.reduce((text, [field, name]) => nameAsSent(text, resolved.get(field)!, name), part.text) })),
  };
}

export function withAppRefInput(
  register: AnyFn, principal: () => string, deps: { storage: Storage; config: AimeatConfig },
): AnyFn {
  return (...args: unknown[]) => {
    const last = args.length - 1;
    const handler = args[last];
    const tool = typeof args[0] === 'string' ? args[0] : '';
    if (typeof handler !== 'function' || !APP_REF_INPUTS[tool]) return register(...args);

    const resolved = async (...handlerArgs: unknown[]): Promise<unknown> => {
      const sent = stringFields(handlerArgs[0]);
      await normalizeAppRefInput(tool, handlerArgs[0], {
        storage: deps.storage, callerOwner: localAccountName(principal()), nodeId: deps.config.nodeId,
      });
      return refusalWithNamesSent(await (handler as AnyFn)(...handlerArgs), sent, stringFields(handlerArgs[0]));
    };

    const next = [...args];
    next[last] = resolved;
    return register(...next);
  };
}
