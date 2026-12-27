/**
 * @file test/unit/schema-pattern-write-points.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The places a schema is written that do not go through validateSchemaItself refuse a
 *   pattern with a shape that can take exponential time too, before anything is stored, and take an
 *   ordinary pattern as before (secaudit 2026-12, portion 25, F-266b9b6454): a workspace's added space
 *   (validateSpaceRequest), a new workspace (provisionWorkspace), a cortex's schema component
 *   (parseCortexManifest) and an app tool manifest on every memory write door (legacyPacingWriteRefusal).
 * @usage cd aimeat && pnpm exec vitest run test/unit/schema-pattern-write-points.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-17 — Initial (secaudit 2026-12, portion 25, F-266b9b6454).
 */
import { describe, expect, it } from 'vitest';
import { validateSpaceRequest } from '../../src/services/workspace/operations/change-core.js';
import { provisionWorkspace, WorkspaceProvisionError } from '../../src/services/workspace/provision.js';
import { parseCortexManifest } from '../../src/services/cortex-record/manifest.js';
import { legacyPacingWriteRefusal } from '../../src/services/morsel/legacy-pacing-write.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';

const UNSAFE = '^(a+)+$';
const EMAIL = '^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$';
const schemaWith = (pattern: string) => ({ type: 'object', properties: { email: { type: 'string', pattern } } });

describe('a workspace space added with a schema', () => {
  const space = [{ name: 'Contacts', namespace: 'shared.contacts', mode: 'records' }];
  it('is refused with SCHEMA_PATTERN_UNSAFE when its pattern can take exponential time', () => {
    const r = validateSpaceRequest(space, { 'shared.contacts': schemaWith(UNSAFE) });
    expect('error' in r && r.error).toMatch(/^SCHEMA_PATTERN_UNSAFE: The schema for "shared\.contacts" has the pattern "\^\(a\+\)\+\$"/);
  });
  it('is taken with an ordinary pattern', () => {
    const r = validateSpaceRequest(space, { 'shared.contacts': schemaWith(EMAIL) });
    expect('error' in r).toBe(false);
  });
});

describe('a new workspace with a schema', () => {
  it('is refused before anything is written', async () => {
    const touched: string[] = [];
    const storage = new Proxy({}, { get: (_t, name) => () => { touched.push(String(name)); throw new Error(`storage.${String(name)} was called`); } }) as unknown as Storage;
    const input = {
      orgId: 'org-1', ownerName: 'alice', ownerGhii: 'alice@aimeat-local-001-dev', name: 'CRM',
      manifest: { objectTypes: [{ name: 'Contacts', namespace: 'shared.contacts', mode: 'records' }] },
      schemas: { 'shared.contacts': schemaWith(UNSAFE) },
    };
    await expect(provisionWorkspace(storage, {} as AimeatConfig, input as Parameters<typeof provisionWorkspace>[2]))
      .rejects.toThrow(WorkspaceProvisionError);
    await expect(provisionWorkspace(storage, {} as AimeatConfig, input as Parameters<typeof provisionWorkspace>[2]))
      .rejects.toThrow(/^SCHEMA_PATTERN_UNSAFE: /);
    expect(touched).toEqual([]);
  });
});

describe('a cortex schema component', () => {
  const yaml = (pattern: string) => [
    'apiVersion: cortex.aimeat.org/v1', 'kind: Extension', 'metadata:', '  name: patterns', '  namespace: alice',
    '  description: "Pattern fixture"', '  author: alice', 'spec:', '  version: "1.0.0"', '  license: MIT', '  components:',
    '    - type: schema', '      name: contact', '      key_pattern: "contact:*"', '      apply_to: prefix', '      schema:',
    '        type: object', '        properties:', '          email:', '            type: string', `            pattern: ${JSON.stringify(pattern)}`,
  ].join('\n');
  it('is an error with SCHEMA_PATTERN_UNSAFE when its pattern can take exponential time', () => {
    const r = parseCortexManifest(yaml(UNSAFE), 'alice');
    expect(r.ok).toBe(false);
    expect((r.errors ?? []).some(e => e.startsWith('SCHEMA_PATTERN_UNSAFE: components[0]: the schema has the pattern'))).toBe(true);
  });
  it('is taken with an ordinary pattern', () => {
    const r = parseCortexManifest(yaml(EMAIL), 'alice');
    expect(r.errors ?? []).toEqual([]);
    expect(r.ok).toBe(true);
  });
});

describe('an app tool manifest on the memory write doors', () => {
  const doc = (pattern: string) => ({ version: 1, tools: [{ name: 'invite', inputSchema: schemaWith(pattern), outputSchema: schemaWith(UNSAFE) }] });
  it('is refused 400 SCHEMA_PATTERN_UNSAFE when a tool\'s inputSchema has such a pattern, naming the tool', () => {
    const r = legacyPacingWriteRefusal('apps.shop.html.tools', doc(UNSAFE));
    expect(r?.status).toBe(400);
    expect(r?.code).toBe('SCHEMA_PATTERN_UNSAFE');
    expect(r?.message).toContain('The inputSchema of tool "invite"');
  });
  it('is taken with an ordinary pattern, and the outputSchema (never run) is not read', () => {
    expect(legacyPacingWriteRefusal('apps.shop.html.tools', doc(EMAIL))).toBeNull();
  });
  it('another key is not read', () => {
    expect(legacyPacingWriteRefusal('notes.shop', doc(UNSAFE))).toBeNull();
  });
});
