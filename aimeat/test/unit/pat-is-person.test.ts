/**
 * @file test/unit/pat-is-person.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An owner-level personal access token is the person (Jouni, 2026-11-04).
 *   isOwnerInPerson (utils/gaii.ts) already let it pass every requireScope as the person, while
 *   readerKindOf (services/classification/reader-kind.ts) called the same token an AI, so the
 *   PERSON_REQUIRED checks refused it a setting the person may loosen (codebase analysis 2026-11-03,
 *   security-architecture finding 1). The two answers now agree for every credential shape: an
 *   owner-level PAT (and the JWT exchanged from one) is the person; a PAT narrower than owner level
 *   (role agent), an agent token, an ecosystem app and an unattended run stay an AI; an app grant
 *   stays the person's screen for reading and is not the account holder in person.
 * @usage cd aimeat && pnpm exec vitest run test/unit/pat-is-person.test.ts
 * @version-history
 *   v1.1.0 -- 2026-12-24 -- No setting is the person's alone any more, so the cases of that rule are gone;
 *     who changes a setting is config-operator-answers.test.ts (security review, item 50.5a).
 *   v1.0.0 -- 2026-11-04 -- Initial (codebase analysis 2026-11-03, PAT ruling).
 */
import { describe, it, expect } from 'vitest';
import { readerKindOf } from '../../src/services/classification/reader-kind.js';
import { isOwnerInPerson } from '../../src/utils/gaii.js';

const ownerPat = { roles: ['owner'], scopes: [], via: 'pat' };
const operatorPat = { roles: ['owner', 'operator'], scopes: [], via: 'pat' };
const narrowPat = { roles: ['agent'], scopes: ['memory:read'], via: 'pat' };
const agent = { roles: ['agent'], scopes: ['operator:admin'] };
const operatorAgent = { roles: ['agent', 'operator'], scopes: ['operator:admin'] };

describe('readerKindOf answers as isOwnerInPerson does for a PAT', () => {
  it('an owner-level or operator-level PAT is the person', () => {
    for (const pat of [ownerPat, operatorPat]) {
      expect(isOwnerInPerson(pat)).toBe(true);
      expect(readerKindOf(pat)).toBe('human');
    }
  });

  it('a PAT narrower than owner level and an agent token stay an AI', () => {
    for (const ai of [narrowPat, agent, operatorAgent]) {
      expect(isOwnerInPerson(ai)).toBe(false);
      expect(readerKindOf(ai)).toBe('ai');
    }
  });

  it('an ecosystem app and an unattended run stay an AI; an app grant keeps its answer', () => {
    expect(readerKindOf({ roles: ['ecosystem'] })).toBe('ai');
    expect(readerKindOf({ roles: ['operator'] })).toBe('ai');
    expect(readerKindOf({ roles: ['app'] })).toBe('human');
    expect(isOwnerInPerson({ roles: ['owner', 'app'] })).toBe(false);
  });
});
