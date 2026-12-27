/**
 * @file src/services/node-docs/openapi-file.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Finds openapi.yaml on disk and reads it, for every code path that needs the contract:
 *   GET /v1/spec (routes/spec.ts), GET /openapi.json (routes/agent-conventions.ts), the operation index
 *   on /v1/docs (services/node-docs/api-index.ts), the request-body contract (services/node-docs/openapi-body-contract.ts)
 *   and the route capabilities (services/invoke/route-capabilities.ts).
 *
 *   The contract lives at the REPO root, outside the aimeat/ package directory, so npm cannot ship it
 *   from there: `files` packs relative to package.json and no entry can name `../openapi.yaml`. The
 *   build copies it to dist/openapi.yaml (scripts/copy-dist-assets.mjs). Each reader used to look only
 *   relative to the working directory, which holds in a repo checkout and in no packaged install, so
 *   every packaged node answered /v1/spec with 404 while its own Link header advertised the address
 *   (reported from an organisation node on 3.18.0, 2026-09-28).
 *
 *   ONE YAML PARSE PER VERSION OF THE FILE. The file is over 5 MB, and one yaml parse of it takes about
 *   3.5 s of CPU where a JSON parse of the same document takes 60 ms. Until 2026-12-21 the body
 *   contract and the route capabilities each parsed it at start, so every node start spent about 7 s
 *   on it, and a route capability's contract read parsed it again. Now the JSON is made once per
 *   process and version (path, size, modification time), and also kept on disk under
 *   node_modules/.cache/aimeat-openapi/, named by the sha256 of the YAML: the next process that reads
 *   the same file reads that JSON instead of parsing the YAML. A file whose content changed has
 *   another hash, so it is never answered from an older copy. The directory holds the newest copy
 *   only. Whoever can write node_modules can already change the code that runs, so the copy adds no
 *   trust that the install did not already have; an install that cannot write there parses as before.
 * @structure findOpenApiFile() → the first existing candidate path, or null;
 *   openApiJson() → the contract as one JSON string, parsed once per version of the file;
 *   openApiDocument() → a fresh object of that JSON, for a reader that walks the contract
 * @usage import { findOpenApiFile, openApiDocument } from './openapi-file.js';
 * @version-history
 *   2026-12-21 — openApiDocument() for every reader, and the JSON kept on disk by the YAML's hash, so
 *     a node start parses no YAML when the contract has not changed (CI: a guard suite's node start).
 *   2026-12-16 — openApiJson(): GET /openapi.json parsed the 5 MB file on every request, about one
 *     second of the event loop each, on a route that needs no credential (security review portion
 *     20, F-b27fc4ad26). The JSON is now kept per path, size and modification time, so a changed file
 *     is read again and the answer is the same document as before.
 *   v1.0.0 — 2026-09-28 — One lookup for the three readers, with the packaged location added.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import { logger } from '../../utils/logger.js';

const here = dirname(fileURLToPath(import.meta.url));

/** The path of openapi.yaml, or null when this install has none. */
export function findOpenApiFile(): string | null {
  // Beside this module first: the contract of the code that is running. The working directory comes
  // last, because a node started from another checkout's directory would otherwise serve that one.
  const candidates = [
    join(here, '..', '..', '..', 'openapi.yaml'),     // built + npm: dist/src/services/node-docs → dist/openapi.yaml
    join(here, '..', '..', '..', '..', 'openapi.yaml'), // dev: aimeat/src/services/node-docs → the repo root
    join(process.cwd(), 'openapi.yaml'),        // started from the repo root
    join(process.cwd(), '..', 'openapi.yaml'),  // started from aimeat/
  ];
  return candidates.find(existsSync) ?? null;
}

/**
 * Where the JSON copies are kept: `.cache/aimeat-openapi` in the nearest node_modules above this module
 * (aimeat/node_modules in a checkout and for dist/, the install's own node_modules for a package).
 * Null when there is none.
 */
export function defaultOpenApiCacheDir(): string | null {
  let dir = here;
  for (let i = 0; i < 8; i++) {
    const nm = join(dir, 'node_modules');
    if (existsSync(nm)) return join(nm, '.cache', 'aimeat-openapi');
    const up = dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return null;
}

const COPY = /^openapi-[0-9a-f]{64}\.json$/;

/** The JSON of `text` from the copy named by its hash, or made from the YAML and kept there. */
function jsonOfYaml(text: string, cacheDir: string | null): string {
  const hash = createHash('sha256').update(text).digest('hex');
  const name = `openapi-${hash}.json`;
  const kept = cacheDir ? join(cacheDir, name) : null;
  if (kept && existsSync(kept)) {
    try { return readFileSync(kept, 'utf-8'); }
    catch (err) { logger.debug('openapi: the kept JSON copy could not be read; parsing the YAML', { file: kept, error: String(err) }); }
  }
  const json = JSON.stringify(YAML.parse(text));
  if (cacheDir && kept) {
    // Best effort: a node that cannot write the copy parses again at its next start, as it did before.
    try {
      mkdirSync(cacheDir, { recursive: true });
      // Written under a name of its own and renamed, so a reader in another process sees the whole
      // file or none of it.
      const part = `${kept}.${process.pid}.part`;
      writeFileSync(part, json);
      renameSync(part, kept);
      for (const f of readdirSync(cacheDir)) {
        if (f === name || !COPY.test(f)) continue;
        try { unlinkSync(join(cacheDir, f)); }
        catch (err) { logger.debug('openapi: an older JSON copy was not removed', { file: f, error: String(err) }); }
      }
    } catch (err) {
      logger.debug('openapi: the JSON copy was not kept; the next start parses the YAML again', { dir: cacheDir, error: String(err) });
    }
  }
  return json;
}

/** The JSON of each file read, with the file version it was made from. */
// process-local: nothing breaks; a cache of a file on this host's disk, so every process answers the same JSON.
const jsonCache = new Map<string, { stamp: string; json: string }>();

/**
 * openapi.yaml as one JSON string, or null when this install has none. The YAML is parsed at most
 * once per version of the file (its path, size and modification time) in a process, and not at all
 * when the copy of its content is on disk, so the JSON and the YAML at /v1/spec still describe the
 * same API after the file changes. Throws when the file is not valid YAML.
 */
export function openApiJson(path: string | null = findOpenApiFile(), cacheDir: string | null = defaultOpenApiCacheDir()): string | null {
  if (!path) return null;
  const st = statSync(path);
  const stamp = `${st.size}|${st.mtimeMs}`;
  const kept = jsonCache.get(path);
  if (kept?.stamp === stamp) return kept.json;
  const json = jsonOfYaml(readFileSync(path, 'utf-8'), cacheDir);
  jsonCache.set(path, { stamp, json });
  return json;
}

/**
 * The contract as a fresh object, or null when this install has none: each call parses the kept JSON
 * (about 60 ms), so a reader may change what it gets without changing another reader's. Throws when
 * the file is not valid YAML.
 */
export function openApiDocument<T = unknown>(path: string | null = findOpenApiFile(), cacheDir: string | null = defaultOpenApiCacheDir()): T | null {
  const json = openApiJson(path, cacheDir);
  return json === null ? null : JSON.parse(json) as T;
}
