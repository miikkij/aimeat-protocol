/**
 * @file test/unit/app-tool-invoke-scope.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_app_tool_invoke declares both scopes its call needs. The tool runs the app tool's
 *   backing extension action with the caller's token, and that route (POST /v1/ext/...) asks ext:invoke.
 *   Until 2026-10-13 the tool declared only exchange:write, so an agent without ext:invoke was offered
 *   the tool and then refused by the route.
 *
 *   Checked on the tool catalog, as the MCP surface decides it:
 *     - the declared words are exchange:invoke and ext:invoke, and exchange:write still covers the first;
 *     - both decide whether the tool is offered: an agent with both words gets it, an agent with one of
 *       them does not.
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-tool-invoke-scope.test.ts
 * @version-history
 *   2026-12-25 — The tests of a node older than 4.0.0 are removed with that code path.
 *   v1.1.0 — 2026-11-02 — The declared word is exchange:invoke, split out of exchange:write (Jouni, 10.25);
 *     a caller holding exchange:write is still offered the tool.
 *   v1.0.0 — 2026-10-13 — Initial (wish-aimeat-app-tool-invoke-ilmoittaa-vain-exchange-write-vaikka-).
 */
import { describe, it, expect } from 'vitest';
import { requiredScopesForTool, scopeAllowsTool } from '../../src/tool-catalog/scopes.js';

const TOOL = 'aimeat_app_tool_invoke';

describe('aimeat_app_tool_invoke declares exchange:invoke and ext:invoke', () => {
    it('the declared scopes include ext:invoke beside exchange:invoke', () => {
        expect(requiredScopesForTool(TOOL).sort()).toEqual(['exchange:invoke', 'ext:invoke']);
    });

    it('both words decide: a caller with both is offered the tool, a caller with one is not', () => {
        expect(scopeAllowsTool(['exchange:invoke', 'ext:invoke'], TOOL)).toBe(true);
        // Who held the old word keeps the tool: exchange:write covers exchange:invoke.
        expect(scopeAllowsTool(['exchange:write', 'ext:invoke'], TOOL)).toBe(true);
        expect(scopeAllowsTool(['exchange:invoke'], TOOL)).toBe(false);
        expect(scopeAllowsTool(['exchange:write'], TOOL)).toBe(false);
        expect(scopeAllowsTool(['ext:invoke'], TOOL)).toBe(false);
        expect(scopeAllowsTool(['exchange:*', 'ext:*'], TOOL)).toBe(true);
        expect(scopeAllowsTool(['*'], TOOL)).toBe(true);
    });
});
