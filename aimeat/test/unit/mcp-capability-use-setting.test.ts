/**
 * @file mcp-capability-use-setting.test.ts
 * @description The node setting mcp.capability_use_approval (services/mcp-client/internal/capability-use-setting.ts),
 *   value by value: the values it takes and the environment's parse with its default. The E2E suite
 *   test/e2e-mcp-proxy.ts Phase 5f drives the setting through PUT /v1/admin/config and the invoke
 *   route; who may change it is config-operator-answers.test.ts.
 * @version-history
 *   v1.2.0 — 2026-12-24 — The operator's agent changes the setting either way; the two cases of the
 *     removed rule are gone (security review, item 50.5a; Jouni, 2026-12-24).
 *   v1.1.0 — 2026-11-04 — The operator's owner-level PAT is the person and may change the setting either
 *     way (Jouni, 2026-11-04; codebase analysis 2026-11-03, PAT ruling); the agent is still refused.
 *   v1.0.0 — 2026-11-03 — Initial (secaudit2026nov02d round 13b).
 */
import { describe, it, expect } from 'vitest';
import { CAPABILITY_USE_APPROVAL_LABEL } from '../../src/services/mcp-client/internal/capability-use-setting.js';
import { mcpCapabilityUseApprovalFrom, MCP_CAPABILITY_USE_APPROVAL_VALUES } from '../../src/config/types-agent-access.js';
import en from '../../locales/en.json' with { type: 'json' };

describe('mcp.capability_use_approval', () => {
  it('takes off, operators and ask, from open to strict', () => {
    expect([...MCP_CAPABILITY_USE_APPROVAL_VALUES]).toEqual(['off', 'operators', 'ask']);
  });

  it('reads the environment, operators when unset or unknown', () => {
    expect(mcpCapabilityUseApprovalFrom(undefined)).toBe('operators');
    expect(mcpCapabilityUseApprovalFrom('')).toBe('operators');
    expect(mcpCapabilityUseApprovalFrom('sometimes')).toBe('operators');
    expect(mcpCapabilityUseApprovalFrom(' ASK ')).toBe('ask');
    expect(mcpCapabilityUseApprovalFrom('off')).toBe('off');
  });

  it('names the setting with the label the Config tab shows', () => {
    expect((en as { dashboard: Record<string, string> }).dashboard.cfg_mcp_capability_use_approval).toBe(CAPABILITY_USE_APPROVAL_LABEL);
  });
});
