/**
 * @file test/unit/service-allow-ask.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A refusal of a parameter's permission hands an agent the one-press allow address, as a
 *   refused tool does (services/permission-ask.ts serviceAsk):
 *     - provenance:write and memory:write-as-owner are words one press may give: "Full access"
 *       carries both and the node does not call either powerful, so the allow page may grant them;
 *     - a refused provenance declaration (ProvenanceScopeError) carries the address, the sentence for
 *       the person and `allowUrl`, and still names provenance:write alone as the missing word;
 *     - a refused write with owner_scope carries the address on both surfaces (resolveWriteTarget,
 *       resolveMcpWriteTarget) in place of the settings path;
 *     - the owner in person and an ecosystem app get no address.
 * @usage cd aimeat && pnpm exec vitest run test/unit/service-allow-ask.test.ts
 * @version-history
 *   2026-12-14 — The person's own session asking owner_scope on MCP writes their memory.
 *   2026-12-13 — Initial (wish-yhden-painalluksen-lupalinkki-oikeuksille-provenance-write-j).
 */
import { describe, it, expect } from 'vitest';
import { isOneClickWord, serviceAsk } from '../../src/services/permission-ask.js';
import { ProvenanceScopeError } from '../../src/services/ai-provenance/provenance.js';
import { resolveMcpWriteTarget, resolveWriteTarget } from '../../src/services/record/write-target.js';
import { scopeDeniedWords } from '../../src/mcp/tool-usage-wrap.js';
import type { AimeatConfig } from '../../src/config.js';

const NODE = 'aimeat-allow-ask-test';
const BASE = 'https://node.example';
const AGENT = `claude#alice@${NODE}`;
const HELD = ['memory:read', 'memory:write', 'agent:read'];
const config = { nodeId: NODE, baseUrl: BASE } as AimeatConfig;

describe('the two words one press may give', () => {
  it('provenance:write and memory:write-as-owner are one-press words', () => {
    expect(isOneClickWord('provenance:write')).toBe(true);
    expect(isOneClickWord('memory:write-as-owner')).toBe(true);
  });
});

describe('a refused provenance declaration', () => {
  it('hands an agent the allow address and the sentence for the person', () => {
    const err = new ProvenanceScopeError(HELD, AGENT, BASE);
    expect(err.allowUrl).toBe(`${BASE}/v1/allow?agent=claude&need=provenance%3Awrite`);
    expect(err.message).toContain(err.allowUrl);
    expect(err.message).toContain('They allow it with one press');
    expect(err.message).toContain('without naming any permission or tool');
    expect(err.message).toContain('repeat the same call');
    // The word the owner is asked for is still this one alone, not the held list.
    expect(scopeDeniedWords({ content: [{ type: 'text', text: `SCOPE_DENIED: ${err.message}` }] })).toEqual(['provenance:write']);
  });

  it('gives no address to the owner in person or to an ecosystem app', () => {
    for (const who of [`alice@${NODE}`, `eco:drum-news#alice@${NODE}`]) {
      const err = new ProvenanceScopeError(HELD, who, BASE);
      expect(err.allowUrl).toBeUndefined();
      expect(err.message).not.toContain('/v1/allow');
      expect(err.message).toContain('Omit the block');
    }
  });
});

describe('a refused write with owner_scope', () => {
  it('the MCP surface hands the address in place of the settings path', () => {
    const out = resolveMcpWriteTarget({
      agentGaii: AGENT, ownerName: 'alice', nodeId: NODE, baseUrl: BASE, scopes: HELD, key: 'progress.x', ownerScope: true,
    });
    expect('deny' in out).toBe(true);
    const deny = (out as { deny: { error: string; how_to_fix: string; allow_url?: string } }).deny;
    expect(deny.error).toBe('SCOPE_DENIED');
    expect(deny.allow_url).toBe(`${BASE}/v1/allow?agent=claude&need=memory%3Awrite-as-owner`);
    expect(deny.how_to_fix).toContain(deny.allow_url);
    expect(deny.how_to_fix).not.toContain('Settings & Controls');
  });

  it('the person\'s own session asking owner_scope writes their memory, as on the REST surface', () => {
    // The handbook tells every chat to pass owner_scope for the person's memory; a person's own
    // session answered SCOPE_DENIED (no scope) or NO_OWNER (with it) before 2026-12-14.
    for (const scopes of [[], ['*']]) {
      const out = resolveMcpWriteTarget({
        agentGaii: `alice@${NODE}`, ownerName: null, nodeId: NODE, baseUrl: BASE, scopes, key: 'notes.x', ownerScope: true,
      });
      expect(out).toEqual({ gaii: `alice@${NODE}` });
    }
    // An agent still needs the scope: the person's own session is no way around it.
    const agent = resolveMcpWriteTarget({ agentGaii: AGENT, ownerName: 'alice', nodeId: NODE, baseUrl: BASE, scopes: [], key: 'notes.x', ownerScope: true });
    expect('deny' in agent).toBe(true);
  });

  it('the REST surface hands the same address', () => {
    const out = resolveWriteTarget({ auth: { sub: AGENT, owner: 'alice', roles: ['agent'], scopes: HELD } }, config, true);
    expect('deny' in out).toBe(true);
    const deny = (out as { deny: { code: string; message: string; allow_url?: string } }).deny;
    expect(deny.code).toBe('SCOPE_DENIED');
    expect(deny.allow_url).toBe(`${BASE}/v1/allow?agent=claude&need=memory%3Awrite-as-owner`);
    expect(deny.message).toContain(deny.allow_url);
  });

  it('serviceAsk answers null for anything that is not an agent', () => {
    expect(serviceAsk(`alice@${NODE}`, ['memory:write-as-owner'], BASE)).toBeNull();
    expect(serviceAsk(`eco:drum-news#alice@${NODE}`, ['memory:write-as-owner'], BASE)).toBeNull();
  });
});
