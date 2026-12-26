/**
 * @file packaged-texts-match-routes.test.ts
 * @description Texts the node ships, held to what its routes do: the text about what a person does on
 *   the screen says which acts a permission opens to an agent, and the endpoint list marks what needs
 *   a sign-in.
 * @structure what a person does on the screen · the endpoint list
 * @usage pnpm exec vitest run test/unit/packaged-texts-match-routes.test.ts
 * @version-history
 *   v1.0.0 - 2026-12-26 - Initial.
 */
import { describe, it, expect } from 'vitest';
import { SCREEN_ONLY_MD } from '../../src/data/screen-only.js';
import { BOOTSTRAP_ENDPOINT_CATALOGUE } from '../../src/data/bootstrap-endpoints.js';
import { isOwnerPrincipal } from '../../src/auth/account-security.js';

describe('what a person does on the screen', () => {
  it('does not say that every act on the list is refused to an agent', () => {
    expect(SCREEN_ONLY_MD).not.toMatch(/refuses an agent on each/);
  });

  it('names the permission that opens an act to an agent', () => {
    expect(isOwnerPrincipal({ roles: ['agent'], scopes: ['account:security'] })).toBe(true);
    for (const word of ['account:security', 'agent:write', 'agent:permissions-add', 'memory:write-reserved']) {
      expect(SCREEN_ONLY_MD, word).toContain(word);
    }
  });

  it('names the tool with which an agent starts the export or proposes a rule', () => {
    expect(SCREEN_ONLY_MD).toContain('aimeat_account_export');
    expect(SCREEN_ONLY_MD).toContain('aimeat_decide_rule_propose');
  });

  it('keeps the heading and the links', () => {
    expect(SCREEN_ONLY_MD).toMatch(/^## On the screen, and why/);
    for (const tab of ['access', 'wallet', 'agents', 'ai', 'dataWallet']) expect(SCREEN_ONLY_MD).toContain(`/v1/profile?tab=${tab}`);
  });
});

describe('the endpoint list of the bootstrap answer', () => {
  it('marks the publishable content and the people directory as signed-in endpoints', () => {
    expect(BOOTSTRAP_ENDPOINT_CATALOGUE.discovery_and_meta.endpoints.portfolio.tier).toBe(1);
    expect(BOOTSTRAP_ENDPOINT_CATALOGUE.identity_and_access.endpoints.ghii_directory.tier).toBe(1);
  });
});
