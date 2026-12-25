/**
 * @file test/unit/ready-reach.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which E2E suites pnpm ready runs for a code change (scripts/lib/ready-reach.ts), read
 *   against this repository's own source and suites: a change picks the suites that call what it
 *   reaches and leaves the rest, and a change on every request's path runs a few suites.
 * @version-history
 *   v1.8.1 — 2026-12-23 — The storage method case reads its file against HEAD: it was red for every
 *     session whose commit changed that file.
 *   v1.8.0 — 2026-12-23 — A sample is drawn from the whole list; every picked suite has a weight.
 *   v1.7.0 — 2026-12-20 — The coverage map is switched off (AIMEAT_COVERAGE_MAP=off): the file was red
 *     on workstations that had one and green in CI, which has none.
 *   v1.6.0 — 2026-12-15 — A CLI dispatch change runs the suites that start the connector process.
 *   v1.5.0 — 2026-11-29 — A change on every request's path runs a sample; a package description none.
 *   v1.4.0 — 2026-11-25 — A file most suites reach runs a sample.
 *   v1.3.0 — 2026-11-25 — A tool definition change names the tools on its changed lines.
 *   v1.2.0 — 2026-11-25 — An openapi.yaml change is placed on the paths it changed.
 *   v1.1.0 — 2026-11-25 — The suites without the e2e- prefix are reachable.
 *   v1.0.0 — 2026-11-24 — Initial.
 */
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { describe, it, expect } from 'vitest';
import { changedToolNames, codeReach, COMMON_SHARE, CONNECTOR_PROCESS_SUITES, FULL_SWEEP, openapiChangedRoutes, packageRuntimeChanged, registeredSuites, methodsOnLines, storageMethodNames } from '../../scripts/lib/ready-reach.js';

const repo = path.resolve(process.cwd(), '..');
// The import way, as CI computes it: a machine's coverage map (its last nightly fetch) changed the
// answer locally and made this file red on every workstation and green in CI.
process.env.AIMEAT_COVERAGE_MAP = 'off';

describe('codeReach', () => {
  it('runs a few suites for a change on every request\'s path, and none for a package description', () => {
    const middleware = codeReach(repo, ['aimeat/src/middleware/envelope.ts']);
    expect(middleware.full).toBeNull();
    expect(middleware.suites).toHaveLength(3);
    // Against HEAD the file has no change at all, so no runtime field changed.
    expect(packageRuntimeChanged(repo, 'HEAD')).toBe(false);
    expect(codeReach(repo, ['aimeat/package.json'], 'HEAD').suites).toEqual([]);
    expect(FULL_SWEEP.test('openapi.yaml')).toBe(false);
  }, 180_000);

  it('draws the few suites of a change every request passes through from the whole list, not from the start of the alphabet', () => {
    const file = 'aimeat/src/middleware/envelope.ts';
    const draw = (seed: string) => codeReach(repo, [file], 'origin/main', seed).suites;
    expect(draw('tree-1')).toEqual(draw('tree-1'));
    const drawn = new Set(['tree-1', 'tree-2', 'tree-3', 'tree-4'].flatMap(draw));
    expect(drawn.size).toBeGreaterThan(3);
  }, 180_000);

  it('weighs a suite by how few other suites call the routes it was picked for', () => {
    const r = codeReach(repo, ['aimeat/src/services/federation/auth-consent.ts']);
    expect(Object.keys(r.weight)).toEqual(expect.arrayContaining(r.suites));
    expect(r.weight['e2e-federated-session']).toBeGreaterThan(Math.min(...r.suites.map(s => r.weight[s]!)));
  }, 180_000);

  it('narrows a storage method file to the suites that reach the code calling its methods', () => {
    const text = [
      'function toRow(r) {', '  return r;', '}',          // 1-3: a helper, not a method
      'export const m = {',                                // 4
      '  async listThings(this: S) {', '    return 1;', '  },',   // 5-7
      '  async countThings(this: S, q: Q) {', '    if (q) return 2;', '  },', // 8-10
      '};', 'function tail() {', '  return 3;', '}',       // 11-14: after the object
    ].join('\n');
    expect(methodsOnLines(text, new Set([9]))).toEqual(['countThings']);
    expect(methodsOnLines(text, new Set([2, 13]))).toEqual([]);
    expect(methodsOnLines(text, new Set())).toEqual(['listThings', 'countThings']);

    const file = 'aimeat/src/storage/providers/postgres-kysely/methods/ai-provenance.ts';
    // Against HEAD, so a commit that changes this very file does not narrow the answer.
    expect(storageMethodNames(repo, file, 'HEAD')).toEqual(expect.arrayContaining(['aiProvenanceFacets', 'createAiProvenance']));
    expect(codeReach(repo, [file], 'HEAD').full).toBeNull();
    // The provider's own wiring is still on every request's path: a few suites, not the whole sweep.
    expect(codeReach(repo, ['aimeat/src/storage/providers/postgres-kysely/index.ts']).suites).toHaveLength(3);
  }, 180_000);

  it('runs a few suites for a boot change, since every suite starts a node', () => {
    const r = codeReach(repo, ['aimeat/src/server-bootstrap/service-init.ts']);
    expect(r.full).toBeNull();
    expect(r.suites.length).toBeGreaterThan(0);
    expect(r.suites.length).toBeLessThan(10);
  });

  it('runs the suites that start the connector process for a change to the CLI dispatch, and not for another change', () => {
    const r = codeReach(repo, ['aimeat/src/tool-dispatch/index.ts']);
    expect(r.full).toBeNull();
    expect(r.suites).toEqual(expect.arrayContaining(CONNECTOR_PROCESS_SUITES));
    const registered = registeredSuites(path.join(repo, 'aimeat')).map(s => path.basename(s, '.ts'));
    for (const s of CONNECTOR_PROCESS_SUITES) expect(registered).toContain(s);
    expect(codeReach(repo, ['aimeat/src/services/federation/auth-consent.ts']).suites).not.toContain('e2e-connect-serve-loopback');
  }, 180_000);

  it('picks the federation suites for the federated sign-in check, and not the library suites', () => {
    const r = codeReach(repo, ['aimeat/src/services/federation/auth-consent.ts']);
    expect(r.full).toBeNull();
    expect(r.suites).toEqual(expect.arrayContaining(['e2e-federated-session', 'e2e-federation-peer-consent', 'e2e-federation-peer-bounds']));
    expect(r.suites).not.toContain('e2e-libs');
  });

  it('reaches the runner\'s suites without the e2e- prefix', () => {
    const suites = registeredSuites(path.join(repo, 'aimeat')).map(s => path.basename(s, '.ts'));
    expect(suites).toEqual(expect.arrayContaining(['federation-mesh', 'federation-multinode', 'api-full', 'e2e-libs']));
    const r = codeReach(repo, ['aimeat/src/services/federation/auth-consent.ts']);
    expect(r.suites).toEqual(expect.arrayContaining(['federation-mesh', 'federation-multinode']));
  });

  it('picks the library suites for a change in the served libraries\' registry, and not the federation suites', () => {
    const r = codeReach(repo, ['aimeat/src/data/library-packs/sdk-ui.ts']);
    expect(r.full).toBeNull();
    expect(r.suites).toContain('e2e-libs');
    expect(r.suites).not.toContain('e2e-federated-session');
  });

  it('matches a route by every fixed part of its path, not by its start alone', () => {
    // /v1/ghii/:ghii/credential: a suite that signs in (/v1/ghii/login) does not call it.
    const r = codeReach(repo, ['aimeat/src/services/vc-issuer.ts']);
    expect(r.full).toBeNull();
    expect(r.suites.length).toBeLessThan(40);
  });

  it('places an openapi.yaml change on the paths it changed, through the components they refer to', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'aimeat-contract-'));
    try {
      const git = (...a: string[]) => execFileSync('git', a, { cwd: dir, encoding: 'utf8' });
      const doc = (amount: string, scheme = 'bearer') => [
        'openapi: 3.1.0',
        'components:',
        '  securitySchemes:',
        `    token: { type: http, scheme: ${scheme} }`,
        '  schemas:',
        `    Money: { type: object, properties: { amount: { type: ${amount} } } }`,
        "    Order: { type: object, properties: { total: { $ref: '#/components/schemas/Money' } } }",
        'paths:',
        '  /v1/orders/{id}:',
        "    get: { responses: { '200': { content: { application/json: { schema: { $ref: '#/components/schemas/Order' } } } } } }",
        '  /v1/notes:',
        "    get: { responses: { '200': { description: ok } } }",
        '',
      ].join('\n');
      git('init', '-q');
      writeFileSync(path.join(dir, 'openapi.yaml'), doc('integer'));
      git('add', 'openapi.yaml');
      git('-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'core.hooksPath=/dev/null', 'commit', '-q', '-m', 'base');
      writeFileSync(path.join(dir, 'openapi.yaml'), doc('number'));
      expect(openapiChangedRoutes(dir, 'HEAD')).toEqual(['/v1/orders/:id']);
      writeFileSync(path.join(dir, 'openapi.yaml'), doc('integer', 'basic'));
      expect(openapiChangedRoutes(dir, 'HEAD')).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('names the tools on a definition file\'s changed lines, not every tool in the file', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'aimeat-tooldefs-'));
    try {
      const git = (...a: string[]) => execFileSync('git', a, { cwd: dir, encoding: 'utf8' });
      const file = 'aimeat/src/tool-catalog/definitions/demo.ts';
      const doc = (second: string) => [
        '// header',
        'export const DEMO = [',
        "  { name: 'aimeat_demo_list',",
        "    description: 'Lists the demos.' },",
        "  { name: 'aimeat_demo_get',",
        `    description: '${second}' },`,
        '];',
        '',
      ].join('\n');
      git('init', '-q');
      mkdirSync(path.join(dir, 'aimeat/src/tool-catalog/definitions'), { recursive: true });
      writeFileSync(path.join(dir, file), doc('Reads one demo.'));
      git('add', '.');
      git('-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'core.hooksPath=/dev/null', 'commit', '-q', '-m', 'base');
      writeFileSync(path.join(dir, file), doc('Reads one demo by its id.'));
      expect(changedToolNames(dir, file, 'HEAD')).toEqual(['aimeat_demo_get']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('runs a sample for a file that most suites reach, not every suite of every route it reaches', () => {
    // owed-gate.ts runs on every app publish, which hundreds of suites do (474 before the file share).
    // The bound is the share rule itself, not a fixed number: with the nightly's coverage map (CI has
    // it, a fresh worktree may not) the answer is the suites that ran the file, 103 on 2026-12-08, and
    // it grows with the suite list. pnpm ready then runs at most MAX_SUITES of them (ready-train.ts).
    const r = codeReach(repo, ['aimeat/src/services/app/owed-gate.ts']);
    expect(r.full).toBeNull();
    expect(r.suites.length).toBeGreaterThan(0);
    expect(r.suites.length).toBeLessThanOrEqual(Math.floor(registeredSuites(path.join(repo, 'aimeat')).length * COMMON_SHARE));
  });

  it('runs no node suite for the Python package', () => {
    expect(codeReach(repo, ['python/aimeat-crewai/src/aimeat_crewai/daemon.py'])).toEqual({ full: null, suites: [], weight: {}, needs: [] });
  });
});
