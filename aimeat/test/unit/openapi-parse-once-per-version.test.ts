/**
 * @file test/unit/openapi-parse-once-per-version.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description openapi.yaml is parsed as YAML at most once per version of the file. A node start used
 *   to parse the 5 MB file twice, about 3.5 s of CPU each (the body contract and the route
 *   capabilities), which was most of what an E2E lane paid in front of every suite. Now one process
 *   parses it once, the next process reads the JSON kept on disk by the YAML's hash and parses none,
 *   a changed file is parsed again and never answered from the older copy, the directory keeps the
 *   newest copy only, and the document every reader gets is the one a YAML parse of the file gives.
 * @version-history
 *   2026-12-21 — Created.
 */
import { describe, it, expect, vi, afterAll } from 'vitest';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const parseCalls = vi.hoisted(() => ({ n: 0 }));
vi.mock('yaml', async (orig) => {
  const real = await orig<typeof import('yaml')>();
  const parse = ((...args: Parameters<typeof real.parse>) => { parseCalls.n++; return real.parse(...args); }) as typeof real.parse;
  const realDefault = (real as unknown as { default: Record<string, unknown> }).default;
  return { ...real, parse, default: { ...realDefault, parse } };
});

const dirs: string[] = [];
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), 'aimeat-openapi-test-'));
  dirs.push(d);
  return d;
}

describe('a node start reads openapi.yaml', () => {
  it('parses the YAML at most once, and not at all in the next process when the copy is kept', async () => {
    const files = await import('../../src/services/node-docs/openapi-file.js') as { defaultOpenApiCacheDir?: () => string | null };
    // A fresh start: no copy of this version on disk yet.
    const cacheDir = files.defaultOpenApiCacheDir?.();
    if (cacheDir) rmSync(cacheDir, { recursive: true, force: true });

    vi.resetModules();
    parseCalls.n = 0;
    const contract = await import('../../src/services/node-docs/openapi-body-contract.js');
    const caps = await import('../../src/services/invoke/route-capabilities.js');
    expect(contract.sharedBodyContract()).not.toBeNull();
    expect(caps.listRouteCapabilities().length).toBeGreaterThan(100);
    expect(parseCalls.n).toBe(1);

    // The next process: a fresh module registry, the same file, the copy on disk.
    vi.resetModules();
    parseCalls.n = 0;
    const contract2 = await import('../../src/services/node-docs/openapi-body-contract.js');
    const caps2 = await import('../../src/services/invoke/route-capabilities.js');
    const c2 = contract2.sharedBodyContract();
    expect(c2).not.toBeNull();
    expect(caps2.listRouteCapabilities().length).toBe(caps.listRouteCapabilities().length);
    expect(parseCalls.n).toBe(0);
    // Use kept: the contract still checks a body.
    expect(c2!.match('PUT', '/v1/memory/notes')).toBeTruthy();
  }, 60_000);

  it('gives every reader the document a YAML parse of the file gives', async () => {
    const { findOpenApiFile, openApiDocument } = await import('../../src/services/node-docs/openapi-file.js');
    const real = await vi.importActual<typeof import('yaml')>('yaml');
    const path = findOpenApiFile()!;
    expect(openApiDocument(path)).toEqual(real.parse(readFileSync(path, 'utf-8')));
  }, 60_000);
});

describe('the JSON copy on disk', () => {
  it('is named by the content, so a changed file is parsed again, and only the newest copy stays', async () => {
    vi.resetModules();
    const { openApiJson, openApiDocument } = await import('../../src/services/node-docs/openapi-file.js');
    const dir = tmp();
    const cacheDir = join(dir, 'cache');
    const file = join(dir, 'openapi.yaml');
    writeFileSync(file, 'openapi: 3.1.0\npaths:\n  /a:\n    get: {}\n');
    parseCalls.n = 0;
    expect(openApiDocument(file, cacheDir)).toEqual({ openapi: '3.1.0', paths: { '/a': { get: {} } } });
    expect(parseCalls.n).toBe(1);
    expect(readdirSync(cacheDir)).toHaveLength(1);

    // Another version of the file: parsed again, never answered from the copy of the first.
    writeFileSync(file, 'openapi: 3.1.0\npaths:\n  /b:\n    post: {}\n');
    const later = Date.now() / 1000 + 5;
    const { utimesSync } = await import('node:fs');
    utimesSync(file, later, later);
    expect(openApiDocument(file, cacheDir)).toEqual({ openapi: '3.1.0', paths: { '/b': { post: {} } } });
    expect(parseCalls.n).toBe(2);
    expect(readdirSync(cacheDir)).toHaveLength(1);

    // A fresh process with the second version: read from the copy, no parse.
    vi.resetModules();
    const again = await import('../../src/services/node-docs/openapi-file.js');
    parseCalls.n = 0;
    expect(again.openApiJson(file, cacheDir)).toBe(JSON.stringify({ openapi: '3.1.0', paths: { '/b': { post: {} } } }));
    expect(parseCalls.n).toBe(0);
    expect(openApiJson(null, cacheDir)).toBeNull();
  });

  it('is skipped where it cannot be written, and the answer stands', async () => {
    vi.resetModules();
    const { openApiDocument } = await import('../../src/services/node-docs/openapi-file.js');
    const dir = tmp();
    const file = join(dir, 'openapi.yaml');
    writeFileSync(file, 'openapi: 3.1.0\n');
    // A file where the directory would be: mkdir fails.
    const blocked = join(dir, 'blocked');
    writeFileSync(blocked, 'not a directory');
    expect(openApiDocument(file, join(blocked, 'cache'))).toEqual({ openapi: '3.1.0' });
  });

  it('is never made from a file that is not valid YAML', async () => {
    vi.resetModules();
    const { openApiDocument } = await import('../../src/services/node-docs/openapi-file.js');
    const dir = tmp();
    const cacheDir = join(dir, 'cache');
    const file = join(dir, 'openapi.yaml');
    writeFileSync(file, 'paths: [unclosed\n');
    expect(() => openApiDocument(file, cacheDir)).toThrow();
    expect(() => readdirSync(cacheDir)).toThrow();
  });
});
