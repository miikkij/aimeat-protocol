/**
 * @file src/mcp/ai-permission-notice.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An MCP tool's answer says when material was left out of it because of the permission
 *   written down for that material (services/classification/permission-gate.ts): one more text block, with the
 *   reason and whom to ask. The REST envelope carries the same notice (middleware/envelope.ts), and the
 *   connector passes that one on, so all three surfaces say it.
 * @structure withPermissionNotice(register)
 * @usage const noticed = withPermissionNotice(register);
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (wish-asiakkaan-lupa-ohjaa-teko-ly).
 */
import { barredByPermission } from '../utils/request-context.js';

type AnyFn = (...args: unknown[]) => unknown;
interface ToolResult { content?: { type?: string; text?: string }[] }

export function withPermissionNotice(register: AnyFn): AnyFn {
  return (...args: unknown[]) => {
    const last = args.length - 1;
    const handler = args[last];
    if (typeof handler !== 'function') return register(...args);
    const noticed = async (...handlerArgs: unknown[]): Promise<unknown> => {
      const result = await (handler as AnyFn)(...handlerArgs) as ToolResult | undefined;
      const notices = barredByPermission(true);
      if (!notices || !result || typeof result !== 'object') return result;
      const said = (result.content ?? []).map(c => c.text ?? '').join('\n');
      const fresh = notices.filter(n => !said.includes(n.says));
      if (!fresh.length) return result;
      return { ...result, content: [...(result.content ?? []), { type: 'text' as const, text: fresh.map(n => n.says).join('\n') }] };
    };
    const next = [...args];
    next[last] = noticed;
    return register(...next);
  };
}
