/**
 * @file test/unit/ai-functions/package-function.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description AI functions phase 5, the pure parts: what a `function` package component may carry,
 *   and the node's own pack, every function of which travels and reads outside text through the
 *   content check (security review of phase 5).
 * @usage cd aimeat && pnpm exec vitest run test/unit/ai-functions/package-function.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-12 — Initial (AI functions phase 5).
 */
import { describe, it, expect } from 'vitest';
import { functionComponentProblems, functionComponentName } from '../../../src/services/packages/install/package-function-component.js';
import { functionPackPackage } from '../../../src/data/example-package-functions.js';

const base = { name: 'shout', version: '1.0.0', title: 'Shout', summary: 'Capital letters.', prompt: 'Write it in capitals.', input: { type: 'object' }, output: { type: 'object' } };
const problems = (extra: Record<string, unknown>) => functionComponentProblems('c', JSON.stringify({ ...base, ...extra }));

describe('a function component', () => {
  it('travels as a prompt function run by its caller', () => {
    expect(problems({})).toEqual([]);
    expect(functionComponentName(JSON.stringify(base))).toBe('shout');
    expect(functionComponentName('not json')).toBeNull();
  });
  it('carries no tag that claims a package, no body of the composer\'s account, no other payer and no grant', () => {
    expect(problems({ tags: ['package:aimeat-functions::system'] }).join()).toContain('RESERVED_TAG');
    expect(problems({ prompt: undefined, body: { kind: 'workflow', workflow: 'w1', version: 1, output_key: 'o.{run}' } }).join()).toContain('FUNCTION_NOT_PORTABLE');
    expect(problems({ payers: { allowed: ['owner'] } }).join()).toContain('FUNCTION_NOT_PORTABLE');
    expect(problems({ visibility: { grants: ['bob@n'] } }).join()).toContain('FUNCTION_NOT_PORTABLE');
    expect(problems({ runAs: { allowed: ['owner'], ownerScopes: ['memory:read'] } }).join()).toContain('FUNCTION_NOT_PORTABLE');
  });
});

describe('the node\'s function pack', () => {
  const pack = functionPackPackage();
  it('has ten functions that all travel', () => {
    expect(pack.components).toHaveLength(10);
    for (const c of pack.components) expect(functionComponentProblems(c.id, c.content)).toEqual([]);
  });
  it('reads the text people get from others through the content check', () => {
    const outside = pack.components.filter(c => JSON.parse(c.content).externalContent === true).map(c => c.id).sort();
    expect(outside).toEqual(['classify', 'compare-texts', 'draft-reply', 'extract-fields', 'pseudonymise', 'score-against-criteria', 'summarise', 'translate']);
  });
});
