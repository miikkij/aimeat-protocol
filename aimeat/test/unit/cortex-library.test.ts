/**
 * @file test/unit/cortex-library.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The rules of a library the operator adds to the running node
 *   (src/services/cortex-record/library.ts): what a file is served as, how its size is counted, what a
 *   manifest may say about the node's shelf and who may say it, and that the shelf holds only while
 *   the account that installed the library is an operator. The last one is read on every use, so it
 *   is tested against a store whose answer changes.
 * @usage cd aimeat && pnpm exec vitest run test/unit/cortex-library.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-19 — Initial (wish-kirjastojen-hallinta-operaattorin-valikosta).
 */
import { describe, it, expect } from 'vitest';
import {
  libFileType, listedFileType, libFileSizeKb, binaryRefusal, libFileBody, libraryFactsOfManifest,
  libraryFactsOf, licenceStatusOf, shelfAsked, shelfRefusal, libFileLimitKb, libraryZipLimitBytes,
  isNodeShelfLibrary, mainLibOf, libraryFilesOf,
} from '../../src/services/cortex-record/library.js';
import { parseCortexManifest } from '../../src/services/cortex-record/manifest.js';
import { strangerMayLoadCortexLib } from '../../src/services/cortex/lib-open.js';
import type { CortexExtensionRecord, Storage } from '../../src/storage/interface.js';

const manifest = (spec: string, components = `    - type: lib
      name: main
      filename: main.js
      exports: [go]
      api_surface: go()
`) => `apiVersion: cortex.aimeat.org/v1
kind: Extension
metadata:
  name: demo-v1
  namespace: alice
  description: A demo library.
spec:
  version: "1.0.0"
${spec}  components:
${components}`;

const recordOf = (text: string, installedBy: string): CortexExtensionRecord => {
  const parsed = parseCortexManifest(text, installedBy);
  if (!parsed.ok || !parsed.extension) throw new Error(`fixture manifest refused: ${parsed.errors?.join('; ')}`);
  return { ...parsed.extension, installedBy, status: 'active', manifest: text };
};

/** A store that knows two accounts, one an operator. `roles` is read on every call. */
const storeOf = (roles: Record<string, string[]>, records: CortexExtensionRecord[] = []) => ({
  getOwner: async (name: string) => (roles[name] ? { name, roles: roles[name] } : null),
  getCortexExtension: async (name: string) => records.find(r => r.name === name) ?? null,
  listCortexExtensions: async () => records,
}) as unknown as Storage;

describe('what a library file is served as', () => {
  it('a script, a stylesheet, JSON and a WebAssembly module each have their type', () => {
    expect(libFileType('a.js').contentType).toMatch(/^application\/javascript/);
    expect(libFileType('a.mjs').contentType).toMatch(/^application\/javascript/);
    expect(libFileType('a.CSS').contentType).toMatch(/^text\/css/);
    expect(libFileType('a.json').contentType).toMatch(/^application\/json/);
    expect(libFileType('core.wasm')).toEqual({ contentType: 'application/wasm', binary: true });
  });

  it('a file with any other extension is served as a script, as every lib file was, and is no asset', () => {
    expect(libFileType('legacy.txt').contentType).toMatch(/^application\/javascript/);
    expect(libFileType('noextension').binary).toBe(false);
    expect(listedFileType('page.html')).toBeNull();
    expect(listedFileType('picture.svg')).toBeNull();
  });

  it('a binary file is counted and served as its bytes, not as its base64 text', () => {
    const bytes = Buffer.alloc(3000, 7);
    const text = bytes.toString('base64');
    expect(libFileSizeKb('core.wasm', text)).toBeCloseTo(3000 / 1024, 5);
    expect(libFileSizeKb('main.js', text)).toBeCloseTo(text.length / 1024, 5);
    expect(Buffer.isBuffer(libFileBody('core.wasm', text))).toBe(true);
    expect((libFileBody('core.wasm', text) as Buffer).equals(bytes)).toBe(true);
    expect(libFileBody('main.js', 'x = 1')).toBe('x = 1');
  });

  it('a binary file whose text is not base64 is refused by name; a text file never is', () => {
    expect(binaryRefusal('core.wasm', 'AGFzbQEAAAA=')).toBeNull();
    expect(binaryRefusal('core.wasm', 'not base64!')).toMatch(/core\.wasm/);
    expect(binaryRefusal('core.wasm', '')).toMatch(/base64/);
    expect(binaryRefusal('core.wasm', 'AGFzbQE')).toMatch(/base64/);
    expect(binaryRefusal('main.js', 'not base64!')).toBeNull();
  });
});

describe('what a manifest says about the library', () => {
  it('reads the shelf, the licence, the holder and the source', () => {
    const facts = libraryFactsOfManifest(manifest('  license: MIT\n  copyright: Example Authors\n  source: https://example.test/demo\n  shelf: node\n'));
    expect(facts).toEqual({ shelf: 'node', licence: 'MIT', copyright: 'Example Authors', source: 'https://example.test/demo' });
    expect(licenceStatusOf(facts)).toBe('declared');
  });

  it('a library without a licence or a holder has an unknown licence', () => {
    expect(licenceStatusOf(libraryFactsOfManifest(manifest('  license: MIT\n')))).toBe('unknown');
    expect(licenceStatusOf(libraryFactsOfManifest(manifest('  copyright: Example Authors\n')))).toBe('unknown');
    expect(licenceStatusOf(libraryFactsOfManifest('not: [a manifest'))).toBe('unknown');
  });

  it('a source that is not an http(s) address is not kept', () => {
    expect(libraryFactsOfManifest(manifest('  source: "javascript:alert(1)"\n')).source).toBeNull();
    expect(libraryFactsOfManifest(manifest('  source: somewhere\n')).source).toBeNull();
  });

  it('the facts of an installed cortex are those of the manifest it holds now', () => {
    const first = recordOf(manifest('  shelf: node\n'), 'alice');
    expect(libraryFactsOf(first).shelf).toBe('node');
    const next = { ...first, version: '1.1.0', manifest: manifest('  license: MIT\n').replace('"1.0.0"', '"1.1.0"') };
    expect(libraryFactsOf(next).shelf).toBeNull();
  });
});

describe('who may ask for the node\'s shelf', () => {
  it('an operator may; anyone else is refused with the field named', () => {
    const text = manifest('  shelf: node\n');
    expect(shelfAsked(text)).toBe('node');
    expect(shelfRefusal(text, true)).toBeNull();
    const refusal = shelfRefusal(text, false);
    expect(refusal?.status).toBe(403);
    expect(refusal?.message).toMatch(/spec\.shelf/);
  });

  it('a manifest without the field is refused to nobody', () => {
    expect(shelfRefusal(manifest(''), false)).toBeNull();
    expect(shelfAsked(manifest(''))).toBeNull();
  });

  it('a shelf, a holder or a source of the wrong shape is refused by name, for an operator too', () => {
    expect(shelfRefusal(manifest('  shelf: community\n'), true)?.message).toMatch(/spec\.shelf/);
    expect(shelfRefusal(manifest('  copyright: [a, b]\n'), true)?.message).toMatch(/spec\.copyright/);
    expect(shelfRefusal(manifest('  source: not-an-address\n'), true)?.message).toMatch(/spec\.source/);
    expect(shelfRefusal(manifest('  shelf: community\n'), true)?.status).toBe(400);
  });

  it('the shelf holds while the installing account is an operator, and is read on every use', async () => {
    const record = recordOf(manifest('  shelf: node\n'), 'alice');
    const roles: Record<string, string[]> = { alice: ['owner', 'operator'], bob: ['owner'] };
    const storage = storeOf(roles, [record]);
    expect(await isNodeShelfLibrary(storage, record)).toBe(true);
    roles.alice = ['owner'];
    expect(await isNodeShelfLibrary(storage, record)).toBe(false);
    // The same manifest held by an account that never was an operator, and by one that is gone.
    expect(await isNodeShelfLibrary(storage, { ...record, installedBy: 'bob' })).toBe(false);
    expect(await isNodeShelfLibrary(storage, { ...record, installedBy: 'nobody' })).toBe(false);
  });

  it('a cortex that does not ask is never on the shelf, whoever installed it', async () => {
    const record = recordOf(manifest('  license: MIT\n'), 'alice');
    expect(await isNodeShelfLibrary(storeOf({ alice: ['owner', 'operator'] }, [record]), record)).toBe(false);
  });
});

describe('the size of one file and of an operator\'s ZIP', () => {
  const config = { cortexMaxLibSizeKb: 512, storageMaxFileSizeMb: 10 };

  it('a cortex keeps the cortex setting; a library on the node\'s shelf takes the node\'s file size when larger', () => {
    expect(libFileLimitKb(config, false)).toBe(512);
    expect(libFileLimitKb(config, true)).toBe(10 * 1024);
    expect(libFileLimitKb({ cortexMaxLibSizeKb: 20000, storageMaxFileSizeMb: 10 }, true)).toBe(20000);
  });

  it('an operator\'s ZIP holds three files of the largest size, and never less than the usual ZIP', () => {
    expect(libraryZipLimitBytes(config, 512 * 1024 * 50)).toBe(10 * 1024 * 1024 * 3);
    expect(libraryZipLimitBytes({ cortexMaxLibSizeKb: 512, storageMaxFileSizeMb: 1 }, 512 * 1024 * 50)).toBe(512 * 1024 * 50);
  });
});

describe('an asset in the manifest', () => {
  const withAssets = `    - type: lib
      name: sheet
      filename: demo.css
      asset: true
    - type: lib
      name: main
      filename: main.js
      exports: [go]
      api_surface: go()
    - type: lib
      name: core
      filename: core.wasm
      asset: true
`;

  it('declares no exports, draws no discovery warning, and is not the entry script', () => {
    const parsed = parseCortexManifest(manifest('', withAssets), 'alice');
    expect(parsed.ok).toBe(true);
    expect((parsed.warnings ?? []).filter(w => /demo\.css|core\.wasm/.test(w))).toEqual([]);
    const record = parsed.extension!;
    expect(mainLibOf(record)?.filename).toBe('main.js');
    expect(libraryFilesOf(record).map(f => `${f.filename}:${f.asset}`)).toEqual(['main.js:false', 'demo.css:true', 'core.wasm:true']);
  });

  it('must be a file of a listed kind', () => {
    const parsed = parseCortexManifest(manifest('', `    - type: lib
      name: page
      filename: page.html
      asset: true
`), 'alice');
    expect(parsed.ok).toBe(false);
    expect(parsed.errors?.join(' ')).toMatch(/page\.html/);
  });

  it('a binary asset whose text is not base64 fails the manifest, naming the file', () => {
    const parsed = parseCortexManifest(manifest('', withAssets), 'alice', { 'main.js': 'x=1', 'demo.css': 'a{}', 'core.wasm': '!!!' });
    expect(parsed.ok).toBe(false);
    expect(parsed.errors?.join(' ')).toMatch(/core\.wasm/);
  });
});

describe('a signed-in-only node and a caller without an account', () => {
  const shelf = recordOf(manifest('  shelf: node\n'), 'alice');
  const plain = { ...recordOf(manifest(''), 'bob'), name: 'plain-v1' };
  const path = (name: string) => `/v1/cortex/${name}/libs/main.js`;

  it('loads a library the operator put on the node\'s shelf, and no other owner\'s cortex', async () => {
    const storage = storeOf({ alice: ['owner', 'operator'], bob: ['owner'] }, [shelf, plain]);
    expect(await strangerMayLoadCortexLib(storage, 'GET', path('demo-v1'))).toBe(true);
    expect(await strangerMayLoadCortexLib(storage, 'GET', path('demo-v1@1.0.0'))).toBe(true);
    expect(await strangerMayLoadCortexLib(storage, 'GET', path('plain-v1'))).toBe(false);
    expect(await strangerMayLoadCortexLib(storage, 'POST', path('demo-v1'))).toBe(false);
  });

  it('stops loading it when the installing account is no longer an operator', async () => {
    const storage = storeOf({ alice: ['owner'] }, [shelf]);
    expect(await strangerMayLoadCortexLib(storage, 'GET', path('demo-v1'))).toBe(false);
  });
});
